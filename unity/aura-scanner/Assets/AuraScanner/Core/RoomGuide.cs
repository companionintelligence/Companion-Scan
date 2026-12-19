using System;
using System.Collections.Generic;

namespace AuraScanner.Core
{
    /// Suggested views from accepted head poses in one tracking epoch. A head direction is a
    /// cue for the wearer, never a claim that a plane, depth or object was measured.
    public sealed class RoomGuide
    {
        private PoseF? _down, _up, _level;
        private bool _secondDown, _secondUp, _sideView, _waist;
        private double _heading;
        private int _mask, _directions, _sector;
        private static readonly double Tilt = Math.Sin(35 * Math.PI / 180);

        private static bool Finite(float n) => !float.IsNaN(n) && !float.IsInfinity(n);

        public static bool Valid(PoseF p)
        {
            double norm2 = p.Qx * p.Qx + p.Qy * p.Qy + p.Qz * p.Qz + p.Qw * p.Qw;
            return Finite(p.X) && Finite(p.Y) && Finite(p.Z) && norm2 >= .25 && norm2 <= 2.25;
        }

        private static bool Moved(PoseF from, PoseF to)
        {
            double dx = to.X - from.X, dz = to.Z - from.Z;
            return dx * dx + dz * dz >= .30 * .30;
        }

        // Short accepted camera path, not a claim that a specific object was recognized.
        // The Unity prototype has dimensions and configured vertical FOV, no measured pinhole.
        private struct View
        {
            public PoseF Pose;
            public double X, Y, Z, Ms;
            public FrameIntrinsics Lens;

            public double Dot(View other) => X * other.X + Y * other.Y + Z * other.Z;
            public double Horizontal => Math.Sqrt(X * X + Z * Z);

            // Mirror projectToFrame for the prototype's centered FOV lens.
            // Project onto camera right and up so roll rotates the crop too.
            public bool Includes(double tx, double ty, double tz)
            {
                double depth = tx * X + ty * Y + tz * Z;
                double distance = Math.Sqrt(tx * tx + ty * ty + tz * tz);
                if (depth <= 0 || depth < Math.Cos(14 * Math.PI / 180) * distance) return false;
                double x = Pose.Qx, y = Pose.Qy, z = Pose.Qz, w = Pose.Qw;
                double s = 2 / (x * x + y * y + z * z + w * w);
                double right = tx * (1 - s * (y * y + z * z)) + ty * s * (x * y + z * w) + tz * s * (x * z - y * w);
                double up = tx * s * (x * y - z * w) + ty * (1 - s * (x * x + z * z)) + tz * s * (y * z + x * w);
                double halfHeight = depth * Math.Tan(Lens.FovYDeg * Math.PI / 360);
                return Math.Abs(up) <= halfHeight && Math.Abs(right) <= halfHeight * Lens.Width / Lens.Height;
            }
        }

        // Match RoomPhotoViews and CaptureSweep. Keep a short set of comparable level poses.
        // A straight approach, a height change or a floor pass cannot show the object's other side.
        private readonly List<View> _recent = new List<View>(16);

        private static bool Sideways(View first, View second)
        {
            if (first.Dot(second) < Math.Cos(20 * Math.PI / 180)) return false;
            double dx = second.Pose.X - first.Pose.X, dz = second.Pose.Z - first.Pose.Z;
            double dy = second.Pose.Y - first.Pose.Y;
            if (dx * dx + dy * dy + dz * dz > 1) return false;
            double x = first.X + second.X, z = first.Z + second.Z;
            double lateral = Math.Abs(dx * z - dz * x);
            return lateral >= .30 * Math.Sqrt(x * x + z * z) && lateral >= Math.Abs(dx * x + dz * z);
        }

        private readonly List<View> _views = new List<View>(16);
        private bool _arcActive, _retry;
        private string _correction;
        private const string CenterCue = "Keep the same spot centered as you move around it.";
        private const string SpacingCue = "If clear, take smaller steps around it. Keep it centered.";
        public bool ArcComplete { get; private set; }
        public int ArcViews => ArcComplete ? 8 : Math.Min(7, _views.Count);

        private void Interrupt()
        {
            _retry |= _views.Count >= 3;
            _views.Clear();
            _correction = null;
        }

        // Same thresholds as the Kotlin and web guides. Work in the original -Z frame.
        private void Observe(View view)
        {
            FrameIntrinsics lens = view.Lens;
            if (view.Ms < 0 || double.IsInfinity(view.Ms) || double.IsNaN(view.Ms) ||
                lens.Width <= 0 || lens.Height <= 0 || !(lens.FovYDeg > 0 && lens.FovYDeg < 180))
            {
                Interrupt();
                return;
            }
            _arcActive = true;
            if (Math.Abs(view.Y) > .78) { Interrupt(); return; }
            if (_views.Count != 0)
            {
                View previous = _views[_views.Count - 1];
                FrameIntrinsics start = _views[0].Lens;
                double gap = view.Ms - previous.Ms;
                double dx = view.Pose.X - previous.Pose.X;
                double dy = view.Pose.Y - previous.Pose.Y;
                double dz = view.Pose.Z - previous.Pose.Z;
                double delta = Math.Sqrt(dx * dx + dy * dy + dz * dz);
                if (gap <= 0 || gap > 2500 || start.Width != lens.Width || start.Height != lens.Height ||
                    Math.Abs(start.FovYDeg - lens.FovYDeg) > 2 ||
                    view.Dot(previous) < Math.Cos(20 * Math.PI / 180) || delta > .65)
                    Interrupt();
                else if (gap < 180 || delta <= .015) return;
            }
            if (_views.Count == 16) _views.RemoveAt(0);
            _views.Add(view);
            if (_views.Count >= 3) _retry = false;
            // Any suffix may pass. Coach the latest eight if none does.
            for (int i = 0; i <= _views.Count - 8; i++)
            {
                _correction = CorrectionFor(i, view);
                if (_correction == null) { ArcComplete = true; break; }
            }
        }

        private string CorrectionFor(int from, View last)
        {
            View first = _views[from];
            if (last.Ms - first.Ms < 1500) return "Slow down. Pause briefly at each angle.";
            double dx = last.Pose.X - first.Pose.X, dz = last.Pose.Z - first.Pose.Z;
            if (Math.Abs(dx * first.Z - dz * first.X) < .30 * first.Horizontal)
                return "If clear, move farther sideways. Keep it centered.";
            double det = first.X * last.Z - first.Z * last.X;
            if (Math.Abs(det) < Math.Sin(8 * Math.PI / 180) * first.Horizontal * last.Horizontal) return CenterCue;
            double t = (dx * last.Z - dz * last.X) / det;
            if (t < .25 || t > 12) return CenterCue;
            // Mirror the normalized spacing checks in view-arc.ts and CaptureSweep.
            double progress = 0, credited = 0;
            int distinct = 1;
            for (int i = from; i < _views.Count; i++)
            {
                View v = _views[i];
                double x = v.Pose.X - first.Pose.X, z = v.Pose.Z - first.Pose.Z;
                double along = (x * dx + z * dz) / (dx * dx + dz * dz);
                if (double.IsNaN(along) || along < progress - .12 || along > progress + .30) return SpacingCue;
                if (along >= credited + .05)
                {
                    credited = along;
                    distinct++;
                }
                progress = Math.Max(progress, along);
                double tx = t * first.X - x, tz = t * first.Z - z, ty = t * first.Y + first.Pose.Y - v.Pose.Y;
                if (!v.Includes(tx, ty, tz)) return CenterCue;
            }
            return distinct >= 8 ? null : SpacingCue;
        }

        public void Accepted(PoseF pose, double? timeMs = null, FrameIntrinsics lens = default)
        {
            if (!Valid(pose)) { Interrupt(); return; }
            // The server pose looks down -Z. Mirror the forward vector to match Quest's +Z sectors.
            double x = pose.Qx, y = pose.Qy, z = pose.Qz, w = pose.Qw;
            double n = x * x + y * y + z * z + w * w;
            double vertical = 2 * (w * x - y * z) / n;
            var view = new View
            {
                Pose = pose, Ms = timeMs.GetValueOrDefault(), Lens = lens,
                X = -2 * (x * z + w * y) / n, Y = vertical, Z = 2 * (x * x + y * y) / n - 1,
            };
            if (!ArcComplete)
            {
                if (timeMs.HasValue) Observe(view);
                else Interrupt();
            }
            if (vertical <= -Tilt)
            {
                _down ??= pose;
                _secondDown |= Moved(_down.Value, pose);
                return;
            }
            if (vertical >= Tilt)
            {
                _up ??= pose;
                _secondUp |= Moved(_up.Value, pose);
                return;
            }
            if (Math.Abs(vertical) > .5) return;
            double angle = Math.Atan2(view.X, -view.Z);
            if (!_level.HasValue)
            {
                _heading = angle;
                _level = pose;
            }
            _sector = (int)Math.Floor((angle - _heading) * 4 / Math.PI + .5) & 7;
            if (Missing(_sector)) _directions++;
            _mask |= 1 << _sector;
            if (!_sideView)
            {
                foreach (View previous in _recent)
                {
                    if (!Sideways(previous, view)) continue;
                    _sideView = true;
                    break;
                }
                if (_sideView) _recent.Clear();
                else
                {
                    if (_recent.Count == 16) _recent.RemoveAt(0);
                    _recent.Add(view);
                }
            }
            _waist |= vertical <= -.20;
        }

        private bool Missing(int sector) => (_mask & (1 << (sector & 7))) == 0;

        public string NextView
        {
            get
            {
                if (!_down.HasValue) return "Look down and pause where the floor meets the wall.";
                if (!_up.HasValue) return "Look up and pause where the ceiling meets the wall.";
                if (_directions == 0) return "Turn slowly to include every wall. Keep part of the last view in sight.";
                for (int d = 1; d <= 4; d++)
                {
                    if (Missing(_sector + d)) return $"Level views {_directions}/8. Turn right slowly. Overlap each view.";
                    if (Missing(_sector - d)) return $"Level views {_directions}/8. Turn left slowly. Overlap each view.";
                }
                if (!_sideView) return "If clear, step sideways for a second angle. Keep the same object in view.";
                if (!_secondDown) return "From another spot, look down across table tops to the floor.";
                if (!_secondUp) return "From another spot, trace the high wall edges up to the ceiling.";
                if (!_waist) return "Tilt down slightly. Follow waist-high edges around furniture.";
                if (_arcActive && !ArcComplete)
                {
                    if (_retry) return "View lost. Center the object and start a slow arc again.";
                    if (_correction != null) return _correction;
                    if (ArcViews == 7) return "Arc 7/8. Move farther around it if clear. Keep it centered.";
                    return $"Arc {ArcViews}/8. If clear, move slowly around one object. Keep it centered.";
                }
                return "Revisit gaps and pause at the starting corner.";
            }
        }
    }
}
