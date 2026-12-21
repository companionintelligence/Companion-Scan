"""Local adapter boundaries. The optional SDK is exercised when installed."""
from importlib.util import find_spec
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]/'scripts'))
import loci_shadow as shadow

REC = dict(id='frame', scope='a/camera/epoch-0/color-v1', xyz=[0., 0., 0.], timeMs=1700000000100,
           embedding=[1., 0.])
QUERY = dict(scope=REC['scope'], xyz=[1., 0., 0.], radiusM=1., sinceMs=REC['timeMs'],
             untilMs=REC['timeMs']+10, limit=4)


class LociShadowTests(unittest.TestCase):
    def test_finite_coordinates_and_milliseconds(self):
        for invalid in (dict(scope=''), dict(xyz=[1, 2]), dict(xyz=[0, True, 2]),
                        dict(embedding=[float('inf')]), dict(embedding=[0, 0])):
            with self.assertRaises(ValueError):
                shadow.validate({**REC, **invalid})
        for bad in (-1, 1.5, True, 4102444800001):
            with self.assertRaises(ValueError):
                shadow.stamp(bad)
        self.assertEqual(shadow.stamp(REC['timeMs']+1).microsecond, 101000)

    @unittest.skipUnless(find_spec('loci'), 'Optional local LOCI install')
    def test_partition_encoder_and_clipped_radius(self):
        records = [REC, {**REC, 'id':'private', 'scope':'b'}, {**REC, 'id':'v2', 'scope':REC['scope']+'2'},
                   {**REC, 'id':'other-vector', 'embedding':[1, 0, 0]}]
        plain, appearance, none, far = shadow.search(records, [
            QUERY, {**QUERY, 'embedding':[1, 0]}, {**QUERY, 'scope':'unknown'},
            {**QUERY, 'xyz':[2., 0., 0.], 'radiusM':2., 'embedding':[1, 0]}])
        self.assertEqual(set(plain), {'frame', 'other-vector'})
        self.assertEqual(appearance, ['frame'])
        self.assertEqual(none, [])
        self.assertEqual(far, ['frame'])
        with self.assertRaisesRegex(ValueError, 'distinct'):
            shadow.search([REC, REC], [QUERY])
        with self.assertRaisesRegex(ValueError, 'time range'):
            shadow.search(records, [{**QUERY, 'untilMs':REC['timeMs']}])


if __name__ == '__main__':
    unittest.main()
