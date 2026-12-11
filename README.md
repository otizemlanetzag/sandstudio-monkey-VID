# SandStudio Monkey VID

A browser-based, JSON-driven 3D animation studio prototype.

## Run

Open the repository through a static web server (ES modules and import maps are used):

```bash
python -m http.server 8000
```

Then visit http://localhost:8000.

No build step is required. Three.js is loaded from jsDelivr, so an internet connection is required.

## Current MVP

- Single master timeline with clips, layer ordering, playback and clip timing.
- GLB/GLTF and OBJ model import.
- Viewport navigation using OrbitControls.
- Drag-to-move and Ctrl+drag-to-rotate selected models.
- Motion recording with a simple smoothing pass.
- Editor panel and editable red pivot markers.
- Video and audio timeline imports.
- Live project JSON preview, JSON download and project JSON import.
- WebM viewport capture export in browsers supporting MediaRecorder.

## Important prototype limitations

- Project JSON stores media filenames, not embedded media. Re-import source media after opening a project.
- Arbitrary OBJ/GLB geometry is not automatically segmented into independently articulated body parts. Red points are currently pivot markers; full skeletal/mesh-part articulation is a later milestone.
- Video clips are currently represented as viewport planes. A dedicated 2D compositing layer, independent of the 3D orbit, is planned.
- Export captures the current viewport at real-time playback speed. Audio muxing and offline frame-accurate rendering are not yet implemented.
- Use a modern browser with WebGL and MediaRecorder support.

## Data model

The in-memory project object is the source of truth. UI operations update it, and the JSON panel is refreshed from that object.

License: GNU AGPL-3.0 (see LICENSE).
