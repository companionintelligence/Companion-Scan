"""Small CPU regressions for the three training modes. Requires NumPy, PyTorch and Pillow."""

import hashlib
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import numpy as np
import torch

import field
import game_support
import guidance
import optical_depth
import pipeline
import points
import portable
import replay_check


def model(joint=True):
    torch.random.default_generator.manual_seed(31)
    return field.Field([0, 0, 0], [4, 3, 4], 32, joint=joint, device="cpu")


def camera(x=0.0, z=0.0):
    pose = np.eye(4)
    pose[:3, 3] = [x, 1.0, z]
    return {"T": pose.tolist(), "K": [1, 1, 1.5, 1.5, 3, 3]}


class JointFieldTest(unittest.TestCase):
    def test_legacy_field_and_joint_rgb_match_portable_renderer(self):
        frame = camera()
        rays = field.rays(frame, 3, device="cpu")
        for joint in (False, True):
            net = model(joint)
            state = net.state_dict()
            self.assertEqual(field.joint_checkpoint({"state": state}), joint)
            rgb, optical, _ = net(rays, 32, False)
            _, surface, _ = net(rays, 32, False, surface=True)
            self.assertEqual(torch.equal(optical, surface), not joint)
            reference = portable.integrate(
                {key: value.numpy() for key, value in state.items()},
                rays[0, :3].numpy(),
                rays[:, 3:].numpy(),
                32,
            )
            np.testing.assert_allclose(rgb.detach().numpy(), reference, atol=1e-6)
        with self.assertRaisesRegex(ValueError, "surface channel"):
            field.joint_checkpoint({"state": model(False).state_dict(), "surface_channel": 15})

    def test_optimizer_cannot_turn_the_surface_channel_into_an_rgb_feature(self):
        net = model()
        rgb, _, _ = net(field.rays(camera(), 3, "cpu"), 32, False)
        field.backward_loss(net, rgb.sum())
        gradient = net.color[0].weight.grad
        self.assertFalse(gradient[:, 14].any())
        self.assertTrue(gradient[:, :14].any())
        self.assertTrue(gradient[:, 15].any())

    def test_envelope_affects_occupancy_but_keeps_optical_targets(self):
        net = model()
        origins = torch.rand(64, 3) - 0.5
        directions = torch.nn.functional.normalize(torch.randn_like(origins), dim=1)
        rays = torch.cat([origins, directions], 1)

        def backward(values):
            torch.random.default_generator.manual_seed(23)
            target = torch.tensor([values]).repeat(len(rays), 1)
            rgb, weights, z, loss = net(rays, 112, False, target)
            delta = torch.autograd.grad(loss, net.body[2].weight)[0]
            self.assertTrue(torch.isfinite(delta).all())
            return rgb, weights, z, loss.item(), delta

        nominal = backward([3.5, 0.8, 1.0])
        limited = backward([2.0, 0.8, 1.0, 2.0, 3.5])
        self.assertTrue(all(torch.equal(a, b) for a, b in zip(nominal[:3], limited[:3])))
        self.assertGreater(abs(nominal[3] - limited[3]), 1e-5)
        self.assertTrue(torch.equal(nominal[4][0], limited[4][0]))
        self.assertGreater((nominal[4][15] - limited[4][15]).abs().max().item(), 1e-5)
        self.assertFalse(limited[4][1:15].any())
        with self.assertRaisesRegex(ValueError, "supervision"):
            backward([2.0, 1.0, 1.0, 1.0])

    def test_detached_cpu_replay_uses_the_surface_channel_without_source_images(self):
        net = model()
        with torch.no_grad():
            # Deliberately keep optical density too low to yield any cloud.
            net.body[2].bias[0] = -20
            net.body[2].bias[15] = 3.5
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            state = {
                "center": net.center.tolist(),
                "radius": net.radius.tolist(),
                "res": 32,
                "surface_channel": 15,
                "novel": [{**camera(), "between": [0, 1]}],
                "state": net.state_dict(),
            }
            torch.save(state, root / "field.pt")
            poses = [{**camera(x), "eye": 0} for x in (0, 0.018, 0.036)]
            (root / "metrics.json").write_text(json.dumps({"manifest": poses}))
            with redirect_stdout(io.StringIO()):
                points.export(root, 10, 16, 10, 0.04, device="cpu")
            output = io.StringIO()
            with redirect_stdout(output):
                replay_check.check(root, cpu=True, width=10, samples=16)
            info = json.loads(output.getvalue())
            self.assertGreater(info["vertices"], 0)
            self.assertEqual(info["original_sha256"], info["detached_sha256"])
            self.assertEqual(
                info["scratch_inputs"], ["field.pt", "field.py", "metrics.json", "points.py"]
            )

    def test_camera_depth_is_axial_and_rejects_weak_and_far_peaks(self):
        weights = torch.zeros(4, 12)
        weights[0, 3] = 0.85
        weights[1, 3] = 0.55
        weights[2, 11] = 0.85
        weights[3, 3] = 0.9
        z = torch.full_like(weights, 2.0)
        z[3] = 0.1
        directions = torch.tensor([[0.6, 0.0, -0.8]]).repeat(4, 1)
        actual = optical_depth.camera_depth(weights, z, directions, torch.tensor([0.0, 0.0, -1.0]))
        self.assertEqual(actual.tolist(), [1600.0, 0.0, 0.0, 0.0])
        self.assertEqual(points.peak_depth(weights, z)[2].tolist(), [True, False, False, False])

    def test_depth_provenance_rejects_mismatched_portable_weights(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "field.npz"
            state = model().state_dict()
            np.savez_compressed(path, **{k: v.numpy() for k, v in state.items()})
            digest = optical_depth.field_digest(root, state)
            self.assertEqual(digest, hashlib.sha256(path.read_bytes()).hexdigest())
            state["bg"][0] += 0.1
            with self.assertRaisesRegex(ValueError, "checkpoint differ"):
                optical_depth.field_digest(root, state)


class GuidanceTest(unittest.TestCase):
    def test_concave_first_exit_and_measured_height(self):
        ref = {
            "floor": {
                "xz": [[-2, -4], [0.5, -4], [0.5, -1], [2, -1], [2, 2], [-2, 2]],
                "elevationM": 0.1,
            },
            "ceiling": {"elevationM": 2.3},
        }
        limit = game_support.envelope_limit(camera(), 3, ref).reshape(3, 3)
        np.testing.assert_allclose(
            limit[1], [(2 - 0.037) * np.sqrt(2), 4 - 0.037, (1 - 0.037) * np.sqrt(2)]
        )
        np.testing.assert_allclose(limit[[0, 2], 1], np.array([1.3, 0.9]) * np.sqrt(2))
        with self.assertRaisesRegex(ValueError, "inside"):
            game_support.envelope_limit(camera(1.5, -1.5), 3, ref)
        rotated = camera(0, -1.5)
        rotated["T"][:3] = [[0, 0, -1, 0], [0, 1, 0, 1], [1, 0, 0, -1.5]]
        self.assertAlmostEqual(game_support.envelope_limit(rotated, 3, ref)[4], 0.5 - 0.037)

    def test_aperture_confidence_is_specific_to_each_mode(self):
        frame = camera()
        frame["K"][:2] = [500, 500]
        rays = field.rays(frame, 3, "cpu")[None]
        door = {
            "label": "DOOR_FRAME",
            "origin": [0, 1, -1],
            "rotation": [0, 0, 0, 1],
            "box2": [-1, -1, 2, 2],
        }
        planes = {
            k: {"elevationM": y, "xz": [[-3, -3], [3, -3], [3, 3], [-3, 3]]}
            for k, y in [("floor", 0), ("ceiling", 2)]
        }
        mesh = (np.zeros((3, 3)), np.array([[0, 1, 2]]), planes, {})
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(guidance, "load", return_value=mesh),
            patch.object(guidance, "zmap", return_value=np.full((3, 3), 2.0, np.float32)),
        ):
            root = Path(folder)
            (root / "bounds").mkdir()
            (root / "bounds" / "spaces.json").write_text(json.dumps({"spaces": [door]}))
            for flags, confidence in [({}, 0.8), ({"detail": True}, 0.0), ({"joint": True}, 0.56)]:
                target, _ = guidance.priors(
                    root, [frame], 3, rays, np.zeros(3), np.full(3, 4.0), **flags
                )
                torch.testing.assert_close(target[0, :, 1], torch.full((9,), confidence))

    def test_field_margins_retain_both_previous_domains(self):
        ref = {
            "floor": {"worldXYZ": [[-1, 0, -1], [1, 0, 1]]},
            "ceiling": {"worldXYZ": [[-1, 2, -1], [1, 2, 1]]},
        }
        with patch.object(guidance, "load", return_value=(None, None, ref, {})):
            np.testing.assert_allclose(guidance.domain(None, False)[1], [1.6, 1.55, 1.55])
            np.testing.assert_allclose(guidance.domain(None, True)[1], [4.8, 1.65, 4.8])
            np.testing.assert_allclose(guidance.domain(None, margin=1.7)[1], [2.7, 1.65, 2.7])
            with self.assertRaises(ValueError):
                guidance.domain(None, True, margin=1.7)

    def test_retry_refuses_a_different_fit_or_changed_capture(self):
        with tempfile.TemporaryDirectory() as folder:
            args = pipeline.parse_args([folder, folder])
            self.assertFalse(pipeline.can_reuse_fit(args))
            path = args.output / "metrics.json"
            saved = {
                "kind": "Joint model",
                "args": {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()},
                "guidance": {"mesh_sha256": "one"},
                "manifest": [],
            }
            path.write_text(json.dumps(saved))
            with (
                patch.object(field, "frames", return_value=[]),
                patch.object(
                    guidance, "load", return_value=(None, None, None, {"mesh_sha256": "one"})
                ),
            ):
                self.assertTrue(pipeline.can_reuse_fit(args))
                saved["guidance"]["mesh_sha256"] = "two"
                path.write_text(json.dumps(saved))
                with self.assertRaisesRegex(ValueError, "Capture changed"):
                    pipeline.can_reuse_fit(args)
                args.steps += 1
                with self.assertRaisesRegex(ValueError, "different fit"):
                    pipeline.can_reuse_fit(args)

    def test_landmark_holdout_identity_and_visibility(self):
        manifest = [
            {
                **camera(i * 0.01, eye * 0.06),
                "eye": eye,
                "index": i,
                "source": f"{eye}/{i}.jpg",
                "sha256": hashlib.sha256(bytes([eye, i])).hexdigest(),
            }
            for eye in (0, 1)
            for i in range(72)
        ]
        train, held, *_ = field.split(manifest)
        self.assertEqual((len(train), len(held)), (96, 16))
        indices = [i for i in range(56) if i % 7 != 3]
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "sparse_train.npy"
            np.save(path, np.tile([0.0, 1.0, -2.0], (301, 1)))
            metadata = {
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                "indices": indices,
                "eye": "left",
                "images": [{k: manifest[i][k] for k in ("source", "sha256")} for i in indices],
            }

            def write(**changed):
                path.with_suffix(".json").write_text(json.dumps({**metadata, **changed}))

            for invalid in [
                {"eye": "right"},
                {"indices": [3, *indices[1:]]},
                {"sha256": "different"},
                {"images": metadata["images"][1:]},
            ]:
                write(**invalid)
                with self.assertRaises(ValueError):
                    game_support.training_points(path, manifest)
            write()
            args = pipeline.parse_args([folder, "out", "--envelope"])
            self.assertEqual(args.landmarks, path)
            self.assertEqual(
                (args.steps, args.extended, args.refit, args.guidance), (5600, 1520, 1280, 0.015)
            )
            priors = torch.zeros(len(manifest), 9, 2)
            priors[:, 0] = torch.tensor([3.0, 1.0])
            priors[:, 1] = torch.tensor([3.0, 0.60])
            priors[:, 2] = torch.tensor([1.0, 0.80])
            result, proof = game_support.condition(
                priors, root, manifest, 3, {}, np.zeros(3), np.full(3, 4.0), path
            )
            self.assertEqual(proof["training_landmarks"]["train_left_indices"], indices)
            torch.testing.assert_close(result[:, :2, :2], priors[:, :2])
            torch.testing.assert_close(result[0, 2], torch.tensor([1.0, 0.104, 1.0]))
            torch.testing.assert_close(result[0, 4], torch.tensor([2.0, 0.86, 0.0]))
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            pipeline.parse_args([folder, "out", "--envelope"])


if __name__ == "__main__":
    torch.set_num_threads(1)
    unittest.main()
