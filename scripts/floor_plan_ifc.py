"""Convert a metric Companion floor plan to reviewable IFC4, with explicit assumptions and quantities."""
import json
import hashlib
import math
import sys

from _exit_with_parent import exit_with_parent

THICKNESS = 0.10
PANEL = 0.04
# Matches the editor's linear tolerance. Projecting onto a reversed wall can
# move two identical jamb coordinates to opposite sides of a floating point tie.
JAMB_EPS_M = 1e-6


def number(n):
    if type(n) not in (int, float) or not math.isfinite(n) or abs(n) > 100000:
        raise ValueError("Invalid coordinate")
    return float(n)


def convert(plan, filename, *, pascal_revision=None):
    import ifcopenshell
    import numpy as np
    import ifcopenshell.validate
    from ifcopenshell.api import aggregate, context, feature, geometry, project, pset, root, spatial, unit
    from shapely.geometry import Polygon, Point

    if (plan["schemaVersion"], plan["frame"], plan["upAxis"], plan["units"]) != (1, "scan", "y", "m"):
        raise ValueError("Requires a metric scan-frame plan")
    walls, rooms, openings = plan["walls"], plan["rooms"], plan.get("openings", [])
    if not 1 <= len(walls) <= 512 or len(rooms) > 128 or len(openings) > 512:
        raise ValueError("Invalid plan size")
    f = project.create_file(version="IFC4")

    def entity(kind, name):
        return root.create_entity(f, ifc_class="Ifc"+kind, name=name)

    def quantity(obj, kind, values):
        q = pset.add_qto(f, product=obj, name="Qto_"+kind+"BaseQuantities")
        pset.edit_qto(f, qto=q, properties=values)

    def position(x, y, z, dx=1, dy=0):
        return np.array([[dx, -dy, 0, x], [dy, dx, 0, y], [0, 0, 1, z], [0, 0, 0, 1]], float)

    def place(obj, rep, matrix):
        geometry.assign_representation(f, product=obj, representation=rep)
        geometry.edit_object_placement(f, product=obj, matrix=matrix)

    def box(obj, matrix, width, height, depth):
        rep = geometry.add_wall_representation(f, context=body, length=width, height=height, thickness=depth)
        place(obj, rep, matrix)

    building = entity("Project", "Companion Scan | derived geometry for review")
    unit.assign_unit(f, length={"is_metric": True, "raw": "METERS"})
    model = context.add_context(f, context_type="Model")
    body = context.add_context(f, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=model)
    storey = building
    for kind in ("Site", "Building", "BuildingStorey"):
        child = entity(kind, "Scan "+kind)
        aggregate.assign_object(f, products=[child], relating_object=storey)
        geometry.edit_object_placement(f, product=child, matrix=np.eye(4))
        storey = child

    floor = number(plan["floorZ"])
    ceiling = number(plan["ceilingZ"]) if plan.get("ceilingZ") is not None else None
    outlines = []
    for i, room in enumerate(rooms):
        points = [(number(x), number(y)) for x, y in room["polygon"]]
        if not 3 <= len(points) <= 4096:
            raise ValueError("Invalid space")
        polygon = Polygon(points)
        if not polygon.is_valid or polygon.area <= 0:
            raise ValueError("Invalid outline")
        outlines.append(polygon)
        space = entity("Space", "Space "+str(i+1))
        aggregate.assign_object(f, products=[space], relating_object=storey)
        quantity(space, "Space", {"NetFloorArea": float(polygon.area)})
        if ceiling is not None and ceiling > floor:
            rep = geometry.add_slab_representation(f, context=body, depth=ceiling-floor,
                                                   polyline=list(polygon.exterior.coords))
            place(space, rep, position(0, 0, floor))

    filled = 0
    for i, item in enumerate(walls):
        x, y, x2, y2 = (number(item[k]) for k in ("x1", "y1", "x2", "y2"))
        length = math.hypot(x2-x, y2-y)
        low, high = number(item.get("bottomZ", floor)), number(item.get("topZ", ceiling))
        if length < 0.01 or high <= low:
            raise ValueError("Missing wall height or length")
        dx, dy = (x2-x)/length, (y2-y)/length
        # Extrude away from the observed inside face whenever a floor outline determines the side.
        if any(p.contains(Point((x+x2)/2-dy*0.03, (y+y2)/2+dx*0.03)) for p in outlines):
            x, y, dx, dy = x2, y2, -dx, -dy
        wall = entity("Wall", "Wall "+str(i+1))
        wall.Tag = str(item.get("planeId", i))[:100]
        wall.Description = "Assumed 100 mm thickness. Unjoined ends. Verify against site."
        # Only the private design handoff sets an identity. A measured return
        # can resemble cladding when two assumed wall bodies overlap. The
        # converter honours identified walls rather than collapsing one face.
        if pascal_revision and plan.get("tool") == "scene-planes" and item.get("planeId"):
            ident = hashlib.sha256(f"{pascal_revision}:wall:{i}".encode()).hexdigest()[:16]
            props = pset.add_pset(f, product=wall, name="Pascal")
            pset.edit_pset(f, pset=props, properties={"NodeId": "wall_"+ident, "NodeType": "wall"})
        spatial.assign_container(f, products=[wall], relating_structure=storey)
        box(wall, position(x, y, low, dx, dy), length, high-low, THICKNESS)
        area = length*(high-low)
        intervals = []
        for j, opening in enumerate(openings):
            if opening.get("wallIndex") != i or opening.get("kind") not in ("door", "window"):
                continue
            u, v, u2, v2 = (number(opening[k]) for k in ("x1", "y1", "x2", "y2"))
            if max(abs((a-x)*dy-(b-y)*dx) for a, b in ((u, v), (u2, v2))) > 0.12:
                continue
            a, b = sorted(((u-x)*dx+(v-y)*dy, (u2-x)*dx+(v2-y)*dy))
            bottom, top = number(opening["bottomZ"]), number(opening["topZ"])
            if a < -JAMB_EPS_M or b > length + JAMB_EPS_M or not low <= bottom < top <= high:
                continue
            a, b = max(0.0, a), min(length, b)
            # Snap numerical contact before cutting the void. A real overlap
            # still excludes the second opening, including when order reverses.
            for start, end, lo, hi in intervals:
                if bottom >= hi or top <= lo:
                    continue
                if abs(a-end) <= JAMB_EPS_M:
                    a = end
                if abs(b-start) <= JAMB_EPS_M:
                    b = start
            if b-a < 0.01 - JAMB_EPS_M or any(
                a < end and b > start and bottom < hi and top > lo for start, end, lo, hi in intervals
            ):
                continue
            intervals.append((a, b, bottom, top))
            hole = entity("OpeningElement", "Opening "+str(j+1))
            feature.add_feature(f, feature=hole, element=wall)
            px, py = x+a*dx, y+a*dy
            box(hole, position(px+0.02*dy, py-0.02*dx, bottom, dx, dy), b-a, top-bottom, THICKNESS+0.04)
            kind = opening["kind"].capitalize()
            panel = entity(kind, kind+" "+str(j+1))
            panel.Tag = str(opening.get("planeId", j))[:100]
            panel.Description = "Placeholder panel. Assumed 40 mm depth."
            spatial.assign_container(f, products=[panel], relating_structure=storey)
            panel.OverallWidth, panel.OverallHeight = b-a, top-bottom
            feature.add_filling(f, opening=hole, element=panel)
            box(panel, position(px-0.03*dy, py+0.03*dx, bottom, dx, dy), b-a, top-bottom, PANEL)
            area -= (b-a)*(top-bottom)
            filled += 1
        quantity(wall, "Wall", {"Length": length, "Height": high-low, "Width": THICKNESS,
                                "GrossSideArea": length*(high-low), "NetSideArea": area})
    building.Description = (f"Estimated from {plan['tool']}. Review required. No survey verification. "
                            f"Wall thickness 100 mm assumed. {len(openings)-filled} openings omitted.")
    f.write(filename)
    reopened = ifcopenshell.open(filename)
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(reopened, logger)
    if logger.statements or len(reopened.by_type("IfcWall")) != len(walls):
        raise ValueError("IFC validation failed")


if __name__ == "__main__":
    exit_with_parent("floor-plan-ifc")
    try:
        with open(sys.argv[1], encoding="utf-8") as source:
            revision = sys.argv[4] if len(sys.argv) == 5 and sys.argv[3] == "--pascal-revision" else None
            convert(json.load(source), sys.argv[2], pascal_revision=revision)
    except ModuleNotFoundError as error:
        # The optional mask-only runtime shares this interpreter but omits IFC dependencies.
        if error.name not in {"ifcopenshell", "numpy", "shapely"}:
            raise
        print(error, file=sys.stderr)
        sys.exit(78)
    except (ValueError, TypeError, KeyError, IndexError) as error:
        print(error, file=sys.stderr)
        sys.exit(65)
