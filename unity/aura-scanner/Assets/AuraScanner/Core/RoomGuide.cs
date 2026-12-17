using System;

namespace AuraScanner.Core
{
    /// Suggested views from accepted head poses in one tracking epoch. A head direction is a
    /// cue for the wearer, never a claim that a plane, depth or object was measured.
    public sealed class RoomGuide
    {
        private PoseF? _down, _up, _level;
        private bool _secondDown, _secondUp, _translated, _waist;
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

        public void Accepted(PoseF pose)
        {
            if (!Valid(pose)) return;
            // The server pose looks down -Z. Mirror the forward vector to match Quest's +Z sectors.
            double x = pose.Qx, y = pose.Qy, z = pose.Qz, w = pose.Qw;
            double n = x * x + y * y + z * z + w * w;
            double vertical = 2 * (w * x - y * z) / n;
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
            double angle = Math.Atan2(-2 * (x * z + w * y), n - 2 * (x * x + y * y));
            if (!_level.HasValue)
            {
                _heading = angle;
                _level = pose;
            }
            _sector = (int)Math.Floor((angle - _heading) * 4 / Math.PI + .5) & 7;
            if (Missing(_sector)) _directions++;
            _mask |= 1 << _sector;
            _translated |= Moved(_level.Value, pose);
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
                if (!_translated) return "If clear, step sideways for a second angle. Keep the same object in view.";
                if (!_secondDown) return "From another spot, look down across table tops to the floor.";
                if (!_secondUp) return "From another spot, trace the high wall edges up to the ceiling.";
                if (!_waist) return "Tilt down slightly. Follow waist-high edges around furniture.";
                return "Revisit gaps and pause at the starting corner.";
            }
        }
    }
}
