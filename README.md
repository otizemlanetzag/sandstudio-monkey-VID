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
- Motion recording starts the timeline clock automatically, avoids duplicate-time keyframes, and extends the model clip while recording.
- Initial `.mse` ZIP extension loader with `manifest.json`, `main.js`, optional `ui.html` and `style.css`.
- Extensions run in a sandboxed iframe. `read_timeline` and `write_json` require explicit manifest permissions; optional network access is restricted by a Content Security Policy to approved origins.

## Important prototype limitations

- Project JSON stores media filenames, not embedded media. Re-import source media after opening a project.
- Automatic character segmentation and skeletal skinning are not implemented. A pivot can be attached to a selected mesh, but complex rig hierarchies still need more work.
- Video clips are currently represented as viewport planes. A dedicated 2D compositing layer, independent of the 3D orbit, is planned.
- Export captures the current viewport at real-time playback speed, including video overlays. Audio muxing and offline frame-accurate rendering are not yet implemented.
- Use a modern browser with WebGL and MediaRecorder support.

## MSE extensions

An extension archive is a ZIP file with the `.mse` extension. It must contain `manifest.json` and `main.js`; `ui.html` and `style.css` are optional. Example manifest:

```json
{
  "name": "Example extension",
  "permissions": ["read_timeline", "write_json"],
  "network_access": ["https://api.example.com"]
}
```

See `examples/timeline-inspector/` for a minimal working example. Zip the contents of that folder (so `manifest.json` is at the ZIP root), rename the ZIP file to `.mse`, and load it with **Extensions**. Inside `main.js`, use `await window.mse.read_timeline()` to read the timeline array, or `await window.mse.write_json(projectDocument)` to replace the project JSON. Model-drawing agents can request `read_model_sources` and `write_model_sources` to read or replace `{obj, mtl}` text in the Model drawing tab. They can request `read_rig` and `write_rig` to inspect the bone hierarchy and set joint rotations (radians) by joint name. Each method requires its matching permission in `manifest.json`; the host asks for approval before running an extension and displays requested API permissions and network origins. The extension iframe has no same-origin access to the editor.

This is an early extension sandbox, not a complete security audit. Do not install untrusted extensions. ZIP assets and richer extension UI integration are still future work.


### Model drawing and skeletal export

The Model drawing editor uses a hierarchical `THREE.Bone` rig. OBJ geometry and MTL material definitions can be supplied in the editor or edited by an approved MSE agent. On GLB export, mesh parts are converted to `SkinnedMesh` objects with per-vertex bone weights and a shared skeleton, so the exported GLB contains actual glTF skin/joint data rather than only pivot groups. OBJ itself has no standard bone data; bones are supplied by the editor rig and attached to imported geometry according to the selected joint.

## Data model

The in-memory project object is the source of truth. UI operations update it, and the JSON panel is refreshed from that object.

License: GNU AGPL-3.0 (see LICENSE).
