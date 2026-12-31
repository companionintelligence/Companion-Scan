# From a kitchen draft to editable furniture

Open a pair with plans from Memory using [What if access](../memory-guides.md#what-if--comparing-private-kitchen-layouts). Choose a visit, open **What if** and add at least one item. Apply pending dimensions first.

Select **Furnished view** on a device with WebGL. **Fit room** gives a perspective view. **Top view** helps inspect the floor. Select the same toggle to return to the transparent blocks. The toggle only affects the current review. Choose **Save design** separately to keep layout edits in Memory. The six pieces in this browser capture come from a synthetic fixture.

[![Editor showing a proposed kitchen, floor reference points and Oscar](../images/screens/editor/furnished.png)](../images/screens/editor/furnished.png)

## What can you trust?

- Dimensions, floor pivots and quarter turns come from the draft. Doors, handles, wood, upholstery, work surfaces, shadows and finishes are illustrative. Orange outlines indicate possible conflicts. Gold panels indicate reserved clearance. A panel represents space to keep free, without predicting the hinge path.
- **Furnished view** also applies to the supported AR placement flow. Save placement first, then check your reference points. The headset keeps the pieces translucent and hides them when it loses placement. You still need to check physical clearances independently.
- **Export furniture** asks before preparing a private GLB for the current layout. The file contains item kinds, dimensions and relative positions in metres. Anyone with the file can see that arrangement. Keep it private. Ending the review interrupts a pending export. It cannot revoke a file already downloaded.

## Edit in Blender

1. Confirm **Export furniture**. Open Blender and choose **File → Import → glTF 2.0**. Select the downloaded GLB.
2. Expand the collection in the Outliner. Select an item's parent, such as `chair-5`, to move all its parts from the floor pivot. Select individual child meshes to edit their finishes. The first item sets the horizontal origin. The other items keep their offsets and orientation.
3. Add a room shell, lights, cameras and any extra staging separately. Keep the original scan and any calibrated references unchanged. The file omits the room, photos, personal labels, design notes, private identifiers, floor anchors and guide. Scan rejects a furniture proposal as a tracked room.

This separate nine-piece synthetic example started with the furniture export. The render below adds a custom shell, daylight, materials, sink, props and landscaping in Blender. It illustrates a finishing pass. The editor does not generate these details from recorded visits.

[![Staged Blender example with an oak island, three chairs, sage cabinetry and a window](../images/what-if-blender.jpg)](../images/what-if-blender.jpg)

## Verification

- [Footprint, projection, disposal and material tests](../../tests/unit/node/guide_furniture.test.ts)
- [Real browser download, metadata, room rejection and access revocation](../../tests/mock-guide-layout.spec.ts)
- [Simulated headset placement, tracking reset and re-entry](../../tests/mock-guide-design-anchors.spec.ts)

These tests use synthetic rooms. Physical tracking, real device frame rate and the accuracy of any particular scan need separate checks.
