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
- Video and audio timeline imports; video is composited as a 2D viewport overlay independent of 3D orbit.
- Project reopening supports relinking the original source media by selecting the files again.
- Live project JSON preview, JSON download and project JSON import.
- WebM export composites the 3D viewport and 2D video overlays in browsers supporting MediaRecorder.

## Important prototype limitations

- Project JSON stores media filenames, not embedded media. Re-import source media after opening a project.
- Automatic character segmentation and skeletal skinning are not implemented. A pivot can be attached to a selected mesh, but complex rig hierarchies still need more work.
- Video clips are currently represented as viewport planes. A dedicated 2D compositing layer, independent of the 3D orbit, is planned.
- Export captures the current viewport at real-time playback speed, including video overlays. Audio muxing and offline frame-accurate rendering are not yet implemented.
- Use a modern browser with WebGL and MediaRecorder support.

## Data model

The in-memory project object is the source of truth. UI operations update it, and the JSON panel is refreshed from that object.

License: GNU AGPL-3.0 (see LICENSE).
