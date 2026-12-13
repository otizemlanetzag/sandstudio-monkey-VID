import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

const $ = id => document.getElementById(id);
const project = { projectVersion:"1.0", exportCameraAngle:{x:0,y:0,z:0}, timeline:[] };
let renderer, scene, camera, orbit, grid, selectedId=null, selectedObject=null, playing=false, currentTime=0, duration=10, zoom=100, recording=false, recordStart=0, recordLast=0, motionTimer=null, dragging=null, pointerDown=null, tool="select", toastTimer;
const objects=new Map(), mediaURLs=new Map(), redMarkers=new Map(), videoElements=new Map(), audioElements=new Map();
const paintedFaces=new Map(),paintOverlays=new Map();
let drawingMode=false,builderRoot=null,builderJoints=new Map(),builderSelected=null,builderJointMarkers=[],builderSelectedPart=null,builderSelectionHelper=null;
const raycaster=new THREE.Raycaster(), pointer=new THREE.Vector2();
const clock=new THREE.Clock();
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const fmt=t=>{const m=Math.floor(t/60),s=t%60;return String(m).padStart(2,"0")+":"+s.toFixed(2).padStart(5,"0")};
const uid=()=> "item_"+Math.random().toString(36).slice(2,9);
function notify(msg){const el=$("toast");el.textContent=msg;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),2400)}
let undoStack=[],redoStack=[],historyTimer=null,historyApplying=false,lastHistorySignature="";
function cloneHistoryRoot(root){
 const pivotRefs=[];
 root.traverse(n=>{if(n.userData?.pivotGroup){pivotRefs.push([n,n.userData.pivotGroup]);delete n.userData.pivotGroup}});
 let copy;
 try{copy=root.clone(true)}finally{for(const [node,group] of pivotRefs)node.userData.pivotGroup=group}
 copy.traverse(n=>{
  if(n.isMesh&&n.geometry)n.geometry=n.geometry.clone();
  if(n.isMesh&&n.material)n.material=Array.isArray(n.material)?n.material.map(m=>m.clone()):n.material.clone();
 });
 return copy;
}
function historySignature(){
 const sceneState=[...objects].map(([id,o])=>{const nodes=[];o.traverse(n=>nodes.push([n.name,n.type,n.visible,n.position.toArray(),n.rotation.toArray(),n.scale.toArray(),n.geometry?.attributes?.position?.count||0,!!n.userData?.paintedPart,!!n.userData?.cutCap]));return [id,nodes]});
 return JSON.stringify([project,selectedId,sceneState]);
}
function captureHistorySnapshot(){
 const signature=historySignature();if(signature===lastHistorySignature)return;
 const roots=new Map();for(const [id,obj] of objects)roots.set(id,cloneHistoryRoot(obj));
 undoStack.push({project:JSON.parse(JSON.stringify(project)),roots,selectedId,currentTime,signature});
 if(undoStack.length>40)undoStack.shift();
 lastHistorySignature=signature;redoStack.length=0;updateHistoryButtons();
}
function scheduleHistorySnapshot(){if(historyApplying)return;clearTimeout(historyTimer);historyTimer=setTimeout(captureHistorySnapshot,250)}
function updateHistoryButtons(){const u=$("undoAction"),r=$("redoAction");if(u)u.disabled=undoStack.length<2;if(r)r.disabled=redoStack.length===0}
function restoreHistorySnapshot(snapshot){
 historyApplying=true;
 for(const obj of objects.values())scene.remove(obj);
 objects.clear();redMarkers.clear();
 for(const key of Object.keys(project))delete project[key];
 Object.assign(project,JSON.parse(JSON.stringify(snapshot.project)));
 for(const [id,stored] of snapshot.roots){
  const root=cloneHistoryRoot(stored);objects.set(id,root);scene.add(root);
  const markers=[];root.traverse(n=>{if(n.isMesh&&n.userData?.jointId){if(n.parent!==root)n.userData.pivotGroup=n.parent;markers.push(n)}});
  if(markers.length)redMarkers.set(id,markers);
 }
 selectedId=snapshot.selectedId;selectedObject=objects.get(selectedId)||null;currentTime=snapshot.currentTime;
 recalculateDuration();renderAll();syncScene(true);$("saveState").textContent="Unsaved changes";
 lastHistorySignature=historySignature();historyApplying=false;updateHistoryButtons();
}
function undo(){clearTimeout(historyTimer);captureHistorySnapshot();if(undoStack.length<2){notify("Nothing to undo");return}const current=undoStack.pop();redoStack.push(current);restoreHistorySnapshot(undoStack[undoStack.length-1]);notify("Undo");}
function redo(){clearTimeout(historyTimer);if(!redoStack.length){notify("Nothing to redo");return}const next=redoStack.pop();undoStack.push(next);restoreHistorySnapshot(next);notify("Redo");}
function markDirty(){ $("saveState").textContent="Unsaved changes"; renderJSON();scheduleHistorySnapshot(); }
function renderJSON(){ $("jsonPreview").textContent=JSON.stringify(project,null,2); }
function autoSplitDisconnectedMeshes(root){
 // Safe mode: only separate genuinely disconnected islands that already
 // exist in the source topology. Never guess anatomical cuts across a body.
 let splitCount=0;
 const meshes=[];root.traverse(n=>{if(n.isMesh&&!n.isSkinnedMesh&&!n.isInstancedMesh&&n.geometry?.attributes?.position)meshes.push(n)});
 for(const mesh of meshes){
  const g=mesh.geometry,pos=g.attributes.position,index=g.index,faceCount=Math.floor((index?index.count:pos.count)/3);
  if(faceCount<2)continue;
  const keyFor=v=>Math.round(pos.getX(v)*1e5)+","+Math.round(pos.getY(v)*1e5)+","+Math.round(pos.getZ(v)*1e5);
  const vertexFaces=new Map(),faces=new Array(faceCount);
  for(let f=0;f<faceCount;f++){const ids=[0,1,2].map(k=>index?index.getX(f*3+k):f*3+k);faces[f]=ids;for(const v of ids){const key=keyFor(v);if(!vertexFaces.has(key))vertexFaces.set(key,[]);vertexFaces.get(key).push(f)}}
  const seen=new Uint8Array(faceCount),components=[];
  for(let seed=0;seed<faceCount;seed++){if(seen[seed])continue;const stack=[seed],component=[];seen[seed]=1;while(stack.length){const f=stack.pop();component.push(f);for(const v of faces[f])for(const next of vertexFaces.get(keyFor(v))||[]){if(!seen[next]){seen[next]=1;stack.push(next)}}}components.push(component)}
  if(components.length<2)continue;
  const parent=mesh.parent;if(!parent)continue;
  const container=new THREE.Group();container.name=mesh.name||"Disconnected parts";mesh.updateMatrix();container.matrix.copy(mesh.matrix);container.matrixAutoUpdate=false;container.matrixWorldNeedsUpdate=true;container.visible=mesh.visible;container.userData={...mesh.userData,autoSeparated:true};
  let partNo=0;
  for(const facesIn of components){
   const ng=new THREE.BufferGeometry(),attrs={};
   for(const [name,attr] of Object.entries(g.attributes)){const values=[],ArrayType=(attr.data?.array||attr.array).constructor;for(const f of facesIn)for(const vi of faces[f])for(let k=0;k<attr.itemSize;k++)values.push(attr.getComponent(vi,k));attrs[name]=new THREE.BufferAttribute(new ArrayType(values),attr.itemSize,attr.normalized)}
   for(const [name,attr] of Object.entries(attrs))ng.setAttribute(name,attr);
   let runStart=0,lastMat=null;
   for(let j=0;j<facesIn.length;j++){const f=facesIn[j],matIndex=g.groups.find(gr=>f*3>=gr.start&&f*3<gr.start+gr.count)?.materialIndex??0;if(lastMat===null)lastMat=matIndex;else if(matIndex!==lastMat){ng.addGroup(runStart,j*3-runStart,lastMat);runStart=j*3;lastMat=matIndex}}
   if(lastMat!==null)ng.addGroup(runStart,facesIn.length*3-runStart,lastMat);
   ng.computeVertexNormals();ng.computeBoundingSphere();
   const part=new THREE.Mesh(ng,mesh.material);part.name=(mesh.name||"Part")+"_"+(++partNo);part.castShadow=mesh.castShadow;part.receiveShadow=mesh.receiveShadow;part.frustumCulled=false;container.add(part);
  }
  parent.add(container);parent.remove(mesh);mesh.geometry.dispose();splitCount+=components.length-1;
 }
 return splitCount;
}

function planeCut(mesh,worldPoint,worldNormal){
 if(!mesh?.isMesh||mesh.isSkinnedMesh||mesh.isInstancedMesh||Object.keys(mesh.geometry.morphAttributes||{}).length)throw Error("Unsupported mesh type");
 const g=mesh.geometry,p=g.attributes.position,idx=g.index,names=Object.keys(g.attributes);mesh.updateWorldMatrix(true,false);
 const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(worldNormal.clone().normalize(),worldPoint.clone()).applyMatrix4(mesh.matrixWorld.clone().invert());
 const eps=Math.max(1e-7,(g.boundingSphere?.radius||1)*1e-6),sides=[[],[]],segments=[];
 const faceMat=f=>g.groups.find(x=>f*3>=x.start&&f*3<x.start+x.count)?.materialIndex||0;
 const vertex=i=>{const a={};for(const n of names){const at=g.attributes[n];a[n]=Array.from({length:at.itemSize},(_,k)=>at.getComponent(i,k))}return a};
 const mix=(a,b,t)=>{const v={};for(const n of names)v[n]=a[n].map((x,k)=>x+(b[n][k]-x)*t);return v};
 const point=v=>new THREE.Vector3(...v.position);
 const add=(out,poly,mi)=>{for(let i=1;i<poly.length-1;i++)out.push({v:[poly[0],poly[i],poly[i+1]],mi})};
 for(let f=0;f<(idx?idx.count:p.count)/3;f++){
  const ids=[0,1,2].map(k=>idx?idx.getX(f*3+k):f*3+k),v=ids.map(vertex),pts=v.map(point),d=pts.map(x=>plane.distanceToPoint(x)),mi=faceMat(f);
  if(d.every(x=>x>=-eps)){add(sides[0],v,mi);continue}if(d.every(x=>x<=eps)){add(sides[1],v,mi);continue}
  const cross=[];
  for(let k=0;k<3;k++){const j=(k+1)%3;if(d[k]*d[j]<-eps*eps){const t=d[k]/(d[k]-d[j]),q=mix(v[k],v[j],t);cross.push(q);}}
  if(cross.length===2)segments.push([point(cross[0]),point(cross[1])]);
  for(let side=0;side<2;side++){const out=[];for(let k=0;k<3;k++){const j=(k+1)%3,inside=side===0?d[k]>=-eps:d[k]<=eps,next=side===0?d[j]>=-eps:d[j]<=eps;if(inside)out.push(v[k]);if(inside!==next&&Math.abs(d[k]-d[j])>eps)out.push(mix(v[k],v[j],d[k]/(d[k]-d[j])))}add(sides[side],out,mi)}
 }
 if(!sides[0].length||!sides[1].length||segments.length<3)throw Error("Plane did not divide the mesh. Aim at the limb base.");
 const key=q=>[q.x,q.y,q.z].map(x=>Math.round(x/eps)).join(","),pts=new Map(),adj=new Map();
 for(const [a,b] of segments){const x=key(a),y=key(b);pts.set(x,a);pts.set(y,b);if(!adj.has(x))adj.set(x,[]);if(!adj.has(y))adj.set(y,[]);adj.get(x).push(y);adj.get(y).push(x)}
 if([...adj.values()].some(x=>x.length!==2))throw Error("Cut edge is not closed. Change viewing angle and retry.");
 const loops=[],seen=new Set();for(const seed of adj.keys()){if(seen.has(seed))continue;const loop=[];let prev=null,cur=seed;do{seen.add(cur);loop.push(pts.get(cur));const ns=adj.get(cur);const next=ns[0]===prev?ns[1]:ns[0];prev=cur;cur=next;if(loop.length>adj.size+1)throw Error("Invalid cut loop")}while(cur!==seed);loops.push(loop)}
 const capPos=[];for(const l of loops){const n=new THREE.Vector3();for(let i=0;i<l.length;i++){const a=l[i],b=l[(i+1)%l.length];n.x+=(a.y-b.y)*(a.z+b.z);n.y+=(a.z-b.z)*(a.x+b.x);n.z+=(a.x-b.x)*(a.y+b.y)}if(n.lengthSq()<1e-12)throw Error("Degenerate cut");n.normalize();const o=l[0],u=l[1].clone().sub(o).normalize(),v=new THREE.Vector3().crossVectors(n,u).normalize(),poly=l.map(q=>{const d=q.clone().sub(o);return new THREE.Vector2(d.dot(u),d.dot(v))});const tris=THREE.ShapeUtils.triangulateShape(poly,[]);if(!tris.length)throw Error("Cap triangulation failed");for(const t of tris)for(const j of t){const q=l[j];capPos.push(q.x,q.y,q.z)}}
 const build=(records,flip)=>{const vals=Object.fromEntries(names.map(n=>[n,[]])),geo=new THREE.BufferGeometry();for(const r of records)for(const v of r.v)for(const n of names)vals[n].push(...v[n]);for(const n of names){const at=g.attributes[n],T=(at.data?.array||at.array).constructor;geo.setAttribute(n,new THREE.BufferAttribute(new T(vals[n]),at.itemSize,at.normalized))}let st=0,last=null;records.forEach((r,i)=>{if(last===null)last=r.mi;if(r.mi!==last){geo.addGroup(st,i*3-st,last);st=i*3;last=r.mi}});if(last!==null)geo.addGroup(st,records.length*3-st,last);geo.computeBoundingSphere();geo.computeBoundingBox();const cp=flip?capPos.reduce((o,x,i)=>{const j=Math.floor(i/9)*9,k=i%9;o[j+(k<3?k+6:k<6?k-3:k)]=x;return o},new Array(capPos.length)):capPos;const cap=new THREE.BufferGeometry();cap.setAttribute("position",new THREE.Float32BufferAttribute(cp,3));cap.computeVertexNormals();return {geo,cap}}
 return [build(sides[0],false),build(sides[1],true)];
}
function performPlaneCut(hit){
 const mesh=hit.object;if(!mesh?.isMesh||mesh.userData.cutCap)throw Error("Click a model surface");
 const halves=planeCut(mesh,hit.point,camera.getWorldDirection(new THREE.Vector3()));
 const group=new THREE.Group();group.name="Plane cut";mesh.updateMatrix();group.matrix.copy(mesh.matrix);group.matrixAutoUpdate=false;
 const sides=halves.map((h,i)=>{const g=new THREE.Group(),body=new THREE.Mesh(h.geo,mesh.material),mat=(Array.isArray(mesh.material)?mesh.material[0]:mesh.material).clone();mat.side=THREE.DoubleSide;const cap=new THREE.Mesh(h.cap,mat);cap.userData.cutCap=true;body.name=i?"Cut side B":"Cut side A";body.castShadow=body.receiveShadow=true;g.add(body,cap);g.userData.paintedPart=true;body.userData.paintedPart=true;return g});
 const smaller=sides[0].children[0].geometry.attributes.position.count<sides[1].children[0].geometry.attributes.position.count?sides[0]:sides[1];smaller.userData.paintedPart=true;
 group.add(...sides);mesh.parent.add(group);mesh.parent.remove(mesh);mesh.geometry.dispose();tool="select";$("cutPlaneTool").classList.remove("active");$("selectTool").classList.add("active");markDirty();notify("Cut complete. Click the smaller side to rotate it, or add a red pivot.");
}


function builderMaterial(color){return new THREE.MeshStandardMaterial({color,roughness:.72,metalness:0})}
function builderJoint(name,parent,position){
 const joint=new THREE.Bone();joint.name=name;joint.position.set(...position);joint.userData.isRigJoint=true;parent.add(joint);builderJoints.set(name,joint);
 const marker=new THREE.Mesh(new THREE.SphereGeometry(.045,12,8),new THREE.MeshBasicMaterial({color:0xff334d,depthTest:false}));marker.position.set(0,0,0);marker.renderOrder=1000;marker.userData.builderJoint=name;marker.userData.builderJointMarker=true;joint.add(marker);builderJointMarkers.push(marker);
 builderSelected=name;return joint;
}
function builderPart(parent,name,geometry,position,material){
 const mesh=new THREE.Mesh(geometry,material);mesh.name=name;mesh.position.set(...position);mesh.castShadow=true;mesh.receiveShadow=true;mesh.userData.builderPart=true;parent.add(mesh);return mesh;
}
function builderCapsuleBetween(parent,name,a,b,radius,material){
 const A=new THREE.Vector3(...a),B=new THREE.Vector3(...b),delta=B.clone().sub(A),mesh=new THREE.Mesh(new THREE.CapsuleGeometry(radius,Math.max(.01,delta.length()-radius*2),5,10),material);
 mesh.name=name;mesh.position.copy(A.clone().add(B).multiplyScalar(.5));mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize());mesh.castShadow=true;mesh.receiveShadow=true;parent.add(mesh);return mesh;
}

function parseBuilderOBJ(){
 const objText=$("builderOBJText").value.trim(),mtlText=$("builderMTLText").value.trim();
 if(!objText)throw Error("Paste OBJ file contents first.");
 let materials=null;
 if(mtlText){materials=new MTLLoader().parse(mtlText,"");materials.preload()}
 const loader=new OBJLoader();if(materials)loader.setMaterials(materials);
 const root=loader.parse(objText);let meshCount=0;
 root.traverse(n=>{if(n.isMesh){meshCount++;n.castShadow=true;n.receiveShadow=true;if(!n.material)n.material=builderMaterial(0x9b82ff);if(n.material)n.material.side=THREE.DoubleSide}});
 if(!meshCount)throw Error("No mesh geometry was found in the OBJ text.");
 return root;
}
function normalizeBuilderOBJ(root){
 root.updateMatrixWorld(true);const box=new THREE.Box3().setFromObject(root),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3()),max=Math.max(size.x,size.y,size.z)||1;
 root.position.sub(center);root.scale.multiplyScalar(1.5/max);root.updateMatrixWorld(true);
}
function addOBJToSelectedJoint(){
 try{
  ensureEmptyBuilderRig();
  const imported=parseBuilderOBJ();normalizeBuilderOBJ(imported);imported.name="Imported OBJ part";imported.traverse(n=>{if(n.isMesh)n.userData.builderPart=true});
  const parent=builderJoints.get(builderSelected)||builderRoot;parent.add(imported);
  markBuilderDirty();notify("OBJ geometry and MTL colors added under "+(builderSelected||"Root"));
 }catch(e){notify("OBJ import failed: "+e.message)}
}
async function convertBuilderOBJToGLB(){
 try{
  const imported=parseBuilderOBJ();normalizeBuilderOBJ(imported);
  const data=await new GLTFExporter().parseAsync(imported,{binary:true,trs:true});
  download(new Blob([data],{type:"model/gltf-binary"}),"converted-model.glb");
  notify("OBJ converted to GLB");
 }catch(e){notify("OBJ to GLB failed: "+e.message)}
}

function makeStarterRig(){
 if(builderRoot&&builderRoot.parent)builderRoot.parent.remove(builderRoot);
 builderJoints.clear();builderJointMarkers=[];builderRoot=new THREE.Group();builderRoot.name="Rigged character";scene.add(builderRoot);
 const fur=builderMaterial(0x9b9b9b),light=builderMaterial(0xc8c8c8),pink=builderMaterial(0xe99cae),dark=builderMaterial(0x252532);
 const torso=builderJoint("Root",builderRoot,[0,1.05,0]);
 builderPart(torso,"Torso",new THREE.CapsuleGeometry(.43,.95,8,16),[0,.12,0],fur).rotation.z=Math.PI/2;
 builderPart(torso,"Chest",new THREE.SphereGeometry(.43,20,14),[.48,.12,0],fur);
 const neck=builderJoint("Neck",torso,[.72,.24,0]);builderPart(neck,"Neck",new THREE.CapsuleGeometry(.19,.35,6,12),[.12,.16,0],fur).rotation.z=-.45;
 const head=builderJoint("Head",neck,[.25,.36,0]);builderPart(head,"Head mesh",new THREE.SphereGeometry(.34,24,18),[.12,.08,0],fur);
 for(const side of [-1,1]){const ear=builderPart(head,"Ear",new THREE.ConeGeometry(.12,.34,12),[.02,.39,side*.2],fur);ear.rotation.z=-.15;builderPart(head,"Inner ear",new THREE.ConeGeometry(.065,.24,12),[.02,.4,side*.2+.035],pink).rotation.z=-.15;builderPart(head,"Eye",new THREE.SphereGeometry(.045,12,8),[.39,.12,side*.19],dark)}
 const tail=builderJoint("Tail",torso,[-.65,.22,0]);builderCapsuleBetween(tail,"Tail base",[0,0,0],[-.4,.16,0],.11,fur);const tailTip=builderJoint("Tail tip",tail,[-.4,.16,0]);builderCapsuleBetween(tailTip,"Tail tip mesh",[0,0,0],[-.48,.35,0],.085,fur);
 for(const x of [-.34,.48])for(const z of [-.25,.25]){
  const name=(x<0?"Rear":"Front")+" leg "+(z<0?"L":"R"),hip=builderJoint(name,torso,[x,-.18,z]);
  builderCapsuleBetween(hip,name+" upper",[0,0,0],[.02,-.48,0],.115,fur);
  const knee=builderJoint(name+" knee",hip,[.02,-.48,0]);builderCapsuleBetween(knee,name+" lower",[0,0,0],[.12,-.42,0],.085,light);
  const paw=builderJoint(name+" paw",knee,[.12,-.42,0]);builderPart(paw,name+" paw mesh",new THREE.SphereGeometry(.13,16,10),[.08,-.02,0],light).scale.set(1,.65,1);
 }
 builderSelected="Root";selectBuilderJoint("Root");orbit.target.set(0,1,0);camera.position.set(0,2.8,6);notify("Starter rig created. Select a joint, add parts, and rotate it.");
}
function selectBuilderJoint(name){
 if(!builderJoints.has(name))return;builderSelected=name;
 const select=$("builderJointSelect");if(select){select.innerHTML="";for(const key of builderJoints.keys()){const o=document.createElement("option");o.value=key;o.textContent=key;select.appendChild(o)}select.value=name}
 const joint=builderJoints.get(name);$("builderJointName").textContent=name;
 for(const axis of ["x","y","z"]){const value=Math.round(THREE.MathUtils.radToDeg(joint.rotation[axis]));$("builder"+axis.toUpperCase()).value=value;$("builder"+axis.toUpperCase()+"Value").textContent=value+"°"}
}
function addBuilderJoint(){
 ensureEmptyBuilderRig();const parent=builderJoints.get(builderSelected)||builderRoot,name="Joint "+(builderJoints.size+1);
 const joint=builderJoint(name,parent,[0,-.35,0]);builderPart(joint,name+" bone",new THREE.CapsuleGeometry(.08,.55,5,10),[0,-.28,0],builderMaterial(0x9b82ff));selectBuilderJoint(name);markBuilderDirty();
}
function ensureEmptyBuilderRig(){
 if(builderRoot)return;
 builderRoot=new THREE.Group();builderRoot.name="Model";scene.add(builderRoot);builderJoints.clear();builderJointMarkers=[];
 builderJoint("Root",builderRoot,[0,0,0]);builderSelected="Root";
}
function addBuilderShape(kind){
 ensureEmptyBuilderRig();
 const parent=builderJoints.get(builderSelected)||builderRoot,color=new THREE.Color($("builderColor")?.value||"#9b82ff"),mat=builderMaterial(color),size=.32;let geo;
 if(kind==="sphere")geo=new THREE.SphereGeometry(size,24,16);
 else if(kind==="box")geo=new THREE.BoxGeometry(size*1.8,size*1.8,size*1.8);
 else if(kind==="cone")geo=new THREE.ConeGeometry(size,size*2,24);
 else if(kind==="cylinder")geo=new THREE.CylinderGeometry(size,size,size*1.8,24);
 else if(kind==="torus")geo=new THREE.TorusGeometry(size,.09,12,32);
 else geo=new THREE.CapsuleGeometry(.16,.42,8,16);
 const mesh=builderPart(parent,kind+" "+(parent.children.filter(n=>n.userData?.builderPart).length+1),geo,[0,-.18,0],mat);
 selectBuilderPart(mesh);markBuilderDirty();
}
function selectBuilderPart(mesh){
 if(builderSelectionHelper){scene.remove(builderSelectionHelper);builderSelectionHelper.geometry?.dispose();builderSelectionHelper=null}
 builderSelectedPart=mesh;$("builderObjectName").textContent=mesh?.name||"No object selected";
 if(!mesh)return;
 builderSelectionHelper=new THREE.BoxHelper(mesh,0xffd166);scene.add(builderSelectionHelper);
 for(const axis of ["x","y","z"]){$("builderPos"+axis.toUpperCase()).value=mesh.position[axis].toFixed(2);$("builderScale"+axis.toUpperCase()).value=mesh.scale[axis].toFixed(2)}
}
function updateBuilderPartTransform(){
 const m=builderSelectedPart;if(!m)return;
 for(const axis of ["x","y","z"]){m.position[axis]=Number($("builderPos"+axis.toUpperCase()).value)||0;m.scale[axis]=Math.max(.05,Number($("builderScale"+axis.toUpperCase()).value)||1)}
 markBuilderDirty();
}
function recolorBuilderSelection(color){
 if(!builderSelectedPart)return;const c=new THREE.Color(color);
 const apply=m=>{if(m?.color)m.color.copy(c)};
 if(Array.isArray(builderSelectedPart.material))builderSelectedPart.material.forEach(apply);else apply(builderSelectedPart.material);
 markBuilderDirty();
}
function duplicateBuilderSelection(){
 if(!builderSelectedPart)return;const copy=builderSelectedPart.clone();copy.geometry=builderSelectedPart.geometry.clone();copy.material=Array.isArray(builderSelectedPart.material)?builderSelectedPart.material.map(m=>m.clone()):builderSelectedPart.material.clone();copy.position.x+=.35;copy.name=builderSelectedPart.name+" copy";copy.userData={...builderSelectedPart.userData};builderSelectedPart.parent.add(copy);selectBuilderPart(copy);markBuilderDirty();
}
function deleteBuilderSelection(){
 if(!builderSelectedPart)return;const m=builderSelectedPart;m.parent?.remove(m);m.geometry?.dispose();if(Array.isArray(m.material))m.material.forEach(x=>x.dispose());else m.material?.dispose();selectBuilderPart(null);markBuilderDirty();
}
function syncBuilderTextareas(){
 if(!builderRoot||!$("builderOBJText")||!$("builderMTLText"))return;
 builderRoot.updateMatrixWorld(true);
 const inverse=builderRoot.matrixWorld.clone().invert(),vertices=[],faces=[],materials=new Map();let vertexOffset=1,meshNo=0;
 builderRoot.traverse(mesh=>{
  if(!mesh.isMesh||mesh.userData?.builderJoint||mesh.userData?.cutCap||mesh.userData?.builderJointMarker)return;
  const pos=mesh.geometry?.attributes?.position;if(!pos)return;
  const material=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
  const color=material?.color||new THREE.Color(0x9b82ff);
  const key=color.getHexString();if(!materials.has(key))materials.set(key,{name:"mat_"+key,color:"#"+key});
  const transform=new THREE.Matrix4().multiplyMatrices(inverse,mesh.matrixWorld),points=[];
  for(let i=0;i<pos.count;i++){const p=new THREE.Vector3(pos.getX(i),pos.getY(i),pos.getZ(i)).applyMatrix4(transform);points.push(p);vertices.push(`v ${p.x.toFixed(6)} ${p.y.toFixed(6)} ${p.z.toFixed(6)}`)}
  const idx=mesh.geometry.index,faceIndices=idx?Array.from(idx.array):Array.from({length:pos.count},(_,i)=>i);
  const materialKey=key;
  faces.push(`o ${(mesh.name||"Object_"+(++meshNo)).replace(/[^\\w.-]/g,"_")}\nusemtl mat_${materialKey}`);
  for(let i=0;i+2<faceIndices.length;i+=3)faces.push(`f ${faceIndices[i]+vertexOffset} ${faceIndices[i+1]+vertexOffset} ${faceIndices[i+2]+vertexOffset}`);
  vertexOffset+=pos.count;
 });
 const mtl=[...materials.values()].map(m=>{const hex=m.color.slice(1),r=parseInt(hex.slice(0,2),16)/255,g=parseInt(hex.slice(2,4),16)/255,b=parseInt(hex.slice(4,6),16)/255;return `newmtl ${m.name}\nKd ${r.toFixed(6)} ${g.toFixed(6)} ${b.toFixed(6)}\nKa 0.000000 0.000000 0.000000\nKs 0.000000 0.000000 0.000000\nd 1.0\n`}).join("\n");
 $("builderOBJText").value=vertices.length?`mtllib model.mtl\n${vertices.join("\n")}\n\n${faces.join("\n")}\n`:"";
 $("builderMTLText").value=mtl;
}
function markBuilderDirty(){if($("builderStatus"))$("builderStatus").textContent="Unsaved model changes";syncBuilderTextareas();}
function updateBuilderRotation(axis,value){const joint=builderJoints.get(builderSelected);if(!joint)return;joint.rotation[axis]=Number(value)*Math.PI/180;const out=$("builder"+axis.toUpperCase()+"Value");if(out)out.textContent=value+"°";markBuilderDirty()}

function buildSkinnedExportRoot(){
 if(!builderRoot)throw Error("No model is open in Model drawing");
 builderRoot.updateMatrixWorld(true);
 const exportRoot=new THREE.Group();exportRoot.name=builderRoot.name||"Rigged model";
 const jointPairs=[],boneIndex=new Map();
 const cloneJoint=(source,parent)=>{
  const bone=new THREE.Bone();bone.name=source.name;bone.position.copy(source.position);bone.quaternion.copy(source.quaternion);bone.scale.copy(source.scale);bone.userData.isRigJoint=true;parent.add(bone);boneIndex.set(source,boneIndex.size);jointPairs.push({source,bone});
  for(const child of source.children)if(child.userData?.isRigJoint)cloneJoint(child,bone);
  return bone;
 };
 for(const child of builderRoot.children)if(child.userData?.isRigJoint)cloneJoint(child,exportRoot);
 if(!jointPairs.length)throw Error("The model has no bones");
 exportRoot.updateMatrixWorld(true);
 const bones=jointPairs.map(x=>x.bone),skeleton=new THREE.Skeleton(bones);skeleton.calculateInverses();
 const rootInverse=builderRoot.matrixWorld.clone().invert();
 builderRoot.traverse(source=>{
  if(!source.isMesh||source.userData?.builderJoint||source.userData?.cutCap)return;
  let owner=source.parent;while(owner&&!boneIndex.has(owner))owner=owner.parent;if(!owner)return;
  const geometry=source.geometry.clone(),toRoot=new THREE.Matrix4().multiplyMatrices(rootInverse,source.matrixWorld);geometry.applyMatrix4(toRoot);
  const count=geometry.attributes.position.count,indices=new Uint16Array(count*4),weights=new Float32Array(count*4),bi=boneIndex.get(owner);
  for(let i=0;i<count;i++){indices[i*4]=bi;weights[i*4]=1}
  geometry.setAttribute("skinIndex",new THREE.Uint16BufferAttribute(indices,4));geometry.setAttribute("skinWeight",new THREE.Float32BufferAttribute(weights,4));
  const skin=new THREE.SkinnedMesh(geometry,source.material);skin.name=source.name;skin.castShadow=source.castShadow;skin.receiveShadow=source.receiveShadow;skin.bind(skeleton,new THREE.Matrix4());exportRoot.add(skin);
 });
 if(!exportRoot.children.some(x=>x.isSkinnedMesh))throw Error("No mesh parts are attached to bones");
 exportRoot.updateMatrixWorld(true);return exportRoot;
}

async function addRigToProject(){
 if(!builderRoot)return notify("Create a model first");
 try{
  const sourceRoot=builderRoot,root=buildSkinnedExportRoot();root.updateMatrixWorld(true);
  const exporter=new GLTFExporter(),data=await exporter.parseAsync(root,{binary:true,trs:true}),blob=new Blob([data],{type:"model/gltf-binary"}),url=URL.createObjectURL(blob),fileName="rigged-model.glb";
  const item={id:uid(),name:fileName,type:"model3D",src:fileName,layer:project.timeline.length,startTime:currentTime,duration:5,position:[0,0,0],rotation:[0,0,0],redPoints:[],motionTrack:[]};
  const markers=[];let n=0;root.traverse(bone=>{if(!bone.isBone)return;const id="joint_"+(++n);item.redPoints.push({jointId:id,position:[0,0,0],partId:bone.name});const marker=new THREE.Mesh(new THREE.SphereGeometry(.035,12,8),new THREE.MeshBasicMaterial({color:0xff303f,depthTest:false,depthWrite:false}));marker.position.set(0,0,0);marker.renderOrder=999;marker.userData={jointId:id,pivotGroup:bone};bone.add(marker);markers.push(marker)});
  mediaURLs.set(item.id,url);addItem(item,root);redMarkers.set(item.id,markers);scene.remove(sourceRoot);builderRoot=null;builderJoints.clear();builderJointMarkers=[];closeDrawingMode();download(blob,fileName);notify("Rigged model added with a real skeletal GLB skin.");
 }catch(e){notify("Could not add rig: "+e.message)}
}
async function exportRigGLB(){
 if(!builderRoot)return notify("Create a model first");
 try{const exporter=new GLTFExporter();const rig=buildSkinnedExportRoot();const data=await exporter.parseAsync(rig,{binary:true,trs:true});const blob=new Blob([data],{type:"model/gltf-binary"});download(blob,"rigged-model.glb");notify("Rigged GLB exported")}catch(e){notify("GLB export failed: "+e.message)}
}
function dockDrawingPanel(node,target){
 if(!node.__drawingHome){
  node.__drawingHome=document.createComment("drawing panel original position");
  node.parentNode.insertBefore(node.__drawingHome,node);
 }
 target.appendChild(node);
}
function restoreDrawingPanel(node){
 if(node.__drawingHome&&node.__drawingHome.parentNode){
  node.__drawingHome.parentNode.insertBefore(node,node.__drawingHome);
  node.__drawingHome.remove();
  node.__drawingHome=null;
 }
}
function startNewBuilderModel(){
 if(builderSelectionHelper){scene.remove(builderSelectionHelper);builderSelectionHelper.geometry?.dispose();builderSelectionHelper=null}
 if(builderRoot){
  scene.remove(builderRoot);
  builderRoot.traverse(node=>{
   if(node.geometry)node.geometry.dispose();
   if(Array.isArray(node.material))node.material.forEach(material=>material.dispose());
   else if(node.material)node.material.dispose();
  });
 }
 builderRoot=new THREE.Group();builderRoot.name="Model";
 scene.add(builderRoot);
 builderJoints.clear();builderJointMarkers=[];builderSelectedPart=null;
 builderJoint("Root",builderRoot,[0,0,0]);builderSelected="Root";
 $("builderObjectName").textContent="No object selected";
 $("builderStatus").textContent="New blank model";
 for(const axis of ["X","Y","Z"]){
  $("builderPos"+axis).value="0";$("builderScale"+axis).value="1";
  $("builder"+axis).value="0";$("builder"+axis+"Value").textContent="0°";
 }
 $("builderColor").value="#9b82ff";
 $("builderOBJText").value="";$("builderMTLText").value="";
 selectBuilderJoint("Root");
}
function openDrawingMode(){
 startNewBuilderModel();
 drawingMode=true;
 $("center").classList.add("drawing-mode");
 $("drawingWorkspace").classList.add("open");
 $("drawingTab").classList.add("active");
 $("viewportEmpty").classList.add("hidden");
 const left=$("leftSidebar"),right=$("rightPanel");
 dockDrawingPanel(document.querySelector(".paint3d-toolbox"),left);
 dockDrawingPanel($("drawingObjImport"),right);
 left.classList.add("drawing-tools-sidebar");
 right.classList.add("drawing-obj-sidebar");
 left.querySelector(".panel-heading span").textContent="PAINT 3D TOOLS";
 right.querySelector(".panel-heading span").textContent="OBJ / COLOR FILES";
 syncBuilderTextareas();
 requestAnimationFrame(()=>resize());
}
function closeDrawingMode(){
 drawingMode=false;
 $("center").classList.remove("drawing-mode");
 $("drawingWorkspace").classList.remove("open");
 $("drawingTab").classList.remove("active");
 const toolbox=document.querySelector(".paint3d-toolbox");
 restoreDrawingPanel(toolbox);
 restoreDrawingPanel($("drawingObjImport"));
 $("leftSidebar").classList.remove("drawing-tools-sidebar");
 $("rightPanel").classList.remove("drawing-obj-sidebar");
 $("leftSidebar").querySelector(".panel-heading span").textContent="PROJECT";
 $("rightPanel").querySelector(".panel-heading span").textContent="PROPERTIES";
 if(builderRoot)scene.remove(builderRoot);
 if(builderSelectionHelper){scene.remove(builderSelectionHelper);builderSelectionHelper.geometry?.dispose();builderSelectionHelper=null;}
 requestAnimationFrame(()=>resize());
}

function init3D(){
 const host=$("viewport"); scene=new THREE.Scene();scene.background=new THREE.Color(0x151b28);
 camera=new THREE.PerspectiveCamera(45,1,.1,1000);camera.position.set(0,3.5,9);
 renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.outputColorSpace=THREE.SRGBColorSpace;host.appendChild(renderer.domElement);
 orbit=new OrbitControls(camera,renderer.domElement);orbit.enableDamping=true;orbit.target.set(0,1,0);
 scene.add(new THREE.HemisphereLight(0xffffff,0x536078,2));const key=new THREE.DirectionalLight(0xffffff,2.2);key.position.set(4,8,6);scene.add(key);
 grid=new THREE.GridHelper(20,20,0x47536a,0x293447);scene.add(grid);
 const floor=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshStandardMaterial({color:0x171e2b,roughness:1}));floor.rotation.x=-Math.PI/2;floor.position.y=-.015;scene.add(floor);
 resize();new ResizeObserver(resize).observe(host);renderer.domElement.addEventListener("pointerdown",onPointerDown);renderer.domElement.addEventListener("pointermove",onPointerMove);window.addEventListener("pointerup",onPointerUp);animate();
}
function resize(){if(!renderer)return;const host=$("viewport");const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix()}
function animate(){requestAnimationFrame(animate);const dt=Math.min(clock.getDelta(),.05);if(playing)advance(dt);if(builderSelectionHelper)builderSelectionHelper.update();orbit.update();renderer.render(scene,camera)}
function getItem(id){return project.timeline.find(x=>x.id===id)}
function worldPosition(obj){const p=new THREE.Vector3();obj.getWorldPosition(p);return [p.x,p.y,p.z]}
function applyMotion(item,t){const track=(item.motionTrack||[]).filter(k=>Array.isArray(k.position)&&Array.isArray(k.rotation)).slice().sort((a,b)=>a.time-b.time);if(!track.length)return;let a=track[0],b=track[track.length-1];if(t<=a.time)b=a;else if(t>=b.time)a=b;else for(let i=0;i<track.length-1;i++){if(track[i].time<=t&&track[i+1].time>=t){a=track[i];b=track[i+1];break}}const span=b.time-a.time;const f=a===b||span<=1e-8?0:clamp((t-a.time)/span,0,1);const lerp=(x,y)=>x+(y-x)*f;const obj=objects.get(item.id);if(!obj)return;obj.position.set(...a.position.map((v,i)=>lerp(v,b.position[i])));obj.rotation.set(...a.rotation.map((v,i)=>lerp(v,b.rotation[i])));const groups=new Map((redMarkers.get(item.id)||[]).filter(m=>m.userData.pivotGroup).map(m=>[m.userData.jointId,m.userData.pivotGroup]));for(const [jointId,group] of groups){const ar=a.joints?.[jointId]||[0,0,0],br=b.joints?.[jointId]||ar;group.rotation.set(...ar.map((v,i)=>lerp(v,br[i])))}}
function syncScene(forceMotion=false){for(const item of project.timeline){const obj=objects.get(item.id);if(obj){const active=currentTime>=item.startTime&&currentTime<=item.startTime+item.duration;obj.visible=active;if(active&&item.type==="model3D"&&(playing||forceMotion))applyMotion(item,currentTime-item.startTime)}}syncVideoAudio();updatePlayhead()}
function advance(dt){currentTime+=dt;if(currentTime>duration){currentTime=0;playing=false;$("playPause").textContent="▶"}syncScene();$("timeReadout").textContent=fmt(currentTime)}
function syncVideoAudio(){const videos=project.timeline.filter(x=>x.type==="video").sort((a,b)=>a.layer-b.layer);for(const item of project.timeline){if(item.type!=="video"&&item.type!=="audio")continue;const el=(item.type==="video"?videoElements:audioElements).get(item.id);if(!el)continue;const t=currentTime-item.startTime;const active=t>=0&&t<=item.duration;if(active){if(Math.abs(el.currentTime-t)>.25)el.currentTime=Math.max(0,t);if(playing&&el.paused)el.play().catch(()=>{});else if(!playing&&!el.paused)el.pause()}else if(!el.paused)el.pause();if(item.type==="video"){el.style.display=active?"block":"none";el.style.zIndex=String(10+videos.indexOf(item));}}}
function recalculateDuration(){duration=Math.max(10,...project.timeline.map(x=>(Number(x.startTime)||0)+(Number(x.duration)||0)));$("durationLabel").textContent=fmt(duration).slice(0,5)}
function addPrimitive(){const g=new THREE.Group();const body=new THREE.Mesh(new THREE.CapsuleGeometry(.55,.9,6,12),new THREE.MeshStandardMaterial({color:0x9a83ff,roughness:.65}));body.position.y=.8;g.add(body);const head=new THREE.Mesh(new THREE.SphereGeometry(.38,24,16),new THREE.MeshStandardMaterial({color:0xd8d1ff}));head.position.y=1.65;g.add(head);const eyes=new THREE.Mesh(new THREE.SphereGeometry(.055,12,8),new THREE.MeshBasicMaterial({color:0x222233}));eyes.position.set(-.13,1.7,.34);g.add(eyes);const eye2=eyes.clone();eye2.position.x=.13;g.add(eye2);return g}
function addItem(item,obj){if(!getItem(item.id))project.timeline.push(item);if(item.type==="model3D"){objects.set(item.id,obj);scene.add(obj);if(!Array.isArray(item.motionTrack)||item.motionTrack.length===0){item.motionTrack=[{time:0,position:obj.position.toArray(),rotation:[obj.rotation.x,obj.rotation.y,obj.rotation.z],joints:{}}];item.position=obj.position.toArray();item.rotation=[obj.rotation.x,obj.rotation.y,obj.rotation.z]}}if(item.type==="video"){const video=document.createElement("video");video.src=mediaURLs.get(item.id);video.muted=true;video.loop=false;video.playsInline=true;video.preload="auto";video.className="video-overlay";video.dataset.itemId=item.id;video.addEventListener("loadedmetadata",()=>{item.duration=video.duration||item.duration;recalculateDuration();renderTimeline();markDirty()});$("viewportWrap").appendChild(video);videoElements.set(item.id,video);item.overlay2D=true;}if(item.type==="audio"){const audio=new Audio(mediaURLs.get(item.id));audio.preload="auto";audioElements.set(item.id,audio)}selectedId=item.id;selectedObject=objects.get(item.id)||null;recalculateDuration();renderAll();if(item.type==="model3D")openEditor();markDirty()}
async function loadModel(file,restoredItem=null){const url=URL.createObjectURL(file);const ext=file.name.split(".").pop().toLowerCase();let obj;if(ext==="obj"){obj=await new OBJLoader().loadAsync(url);const mtlFile=[...$("modelFiles").files].find(f=>f.name.toLowerCase().endsWith(".mtl"));if(mtlFile){const {MTLLoader}=await import("three/addons/loaders/MTLLoader.js");const loader=new MTLLoader();const materials=loader.parse(await mtlFile.text(),"");materials.preload();const parsed=new OBJLoader();parsed.setMaterials(materials);obj=await parsed.loadAsync(url)}}else{const gltf=await new GLTFLoader().loadAsync(url);obj=gltf.scene}
 const separatedParts=autoSplitDisconnectedMeshes(obj);obj.traverse(n=>{if(n.isMesh){n.castShadow=true;n.receiveShadow=true;if(n.material){n.material.side=THREE.DoubleSide}}});obj.updateWorldMatrix(true,true);const sourceWorldMatrix=obj.matrixWorld.clone();const box=new THREE.Box3().setFromObject(obj),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());const max=Math.max(size.x,size.y,size.z)||1;const scale=3/max;const modelRoot=new THREE.Group();const normalizer=new THREE.Group();normalizer.scale.setScalar(scale);normalizer.position.set(-center.x*scale,-box.min.y*scale,-center.z*scale);obj.matrix.copy(sourceWorldMatrix);obj.matrixAutoUpdate=false;obj.matrixWorldNeedsUpdate=true;normalizer.add(obj);modelRoot.add(normalizer);modelRoot.position.set(0,0,0);const item=restoredItem||{id:uid(),name:file.name,type:"model3D",src:file.name,layer:project.timeline.length,startTime:currentTime,duration:5,position:[0,0,0],rotation:[0,0,0],redPoints:[],motionTrack:[]};mediaURLs.set(item.id,url);if(restoredItem){modelRoot.position.fromArray(item.position||[0,0,0]);modelRoot.rotation.set(...(item.rotation||[0,0,0]));}else{item.position=[0,0,0];item.rotation=[0,0,0];}addItem(item,modelRoot);if(restoredItem)applyMotion(item,currentTime-item.startTime);notify((restoredItem?"Model media restored":"Model imported")+(separatedParts?" · auto-separated "+separatedParts+" mesh island(s)":""))}
function importVideo(file){const id=uid(),url=URL.createObjectURL(file);mediaURLs.set(id,url);const item={id,name:file.name,type:"video",src:file.name,layer:project.timeline.length,startTime:currentTime,duration:5,redPoints:[],motionTrack:[]};addItem(item,new THREE.Group());notify("Video added to timeline")}
function importAudio(file){const id=uid(),url=URL.createObjectURL(file);mediaURLs.set(id,url);const item={id,name:file.name,type:"audio",src:file.name,layer:project.timeline.length,startTime:currentTime,duration:10,redPoints:[],motionTrack:[]};addItem(item,new THREE.Group());notify("Audio added to timeline")}
function renderAll(){renderLayers();renderTimeline();renderProperties();renderJSON();$("viewportEmpty").classList.toggle("hidden",project.timeline.some(x=>x.type==="model3D"));$("layerCount").textContent=project.timeline.length+" ITEMS"}
function renderLayers(){const list=$("layerList");list.innerHTML="";const sorted=[...project.timeline].sort((a,b)=>b.layer-a.layer);if(!sorted.length){list.innerHTML='<div class="empty-small">Imported items will appear here.</div>';return}for(const item of sorted){const row=document.createElement("div");row.className="layer-row"+(item.id===selectedId?" selected":"");row.innerHTML='<span class="layer-symbol">'+(item.type==="model3D"?"◇":item.type==="video"?"▣":"♫")+'</span><span class="layer-name"></span><span class="layer-kind">'+item.type.replace("model3D","3D")+'</span>';row.querySelector(".layer-name").textContent=item.name;row.onclick=()=>selectItem(item.id);list.appendChild(row)}}
function renderTimeline(){const labels=$("trackLabels"),tracks=$("tracks"),ruler=$("ruler"),inner=$("timelineInner");labels.innerHTML='<div class="ruler-spacer">TRACKS</div>';tracks.innerHTML="";ruler.innerHTML="";const scale=zoom;inner.style.width=Math.max($("timelineScroll").clientWidth,duration*scale)+"px";for(let s=0;s<=duration;s+=1){const mark=document.createElement("span");mark.className="ruler-mark";mark.style.left=(s*scale+5)+"px";mark.textContent=s%5===0?fmt(s).slice(0,5):"·";ruler.appendChild(mark)}
 const sorted=[...project.timeline].sort((a,b)=>a.layer-b.layer);if(!sorted.length){tracks.innerHTML='<div class="timeline-empty">Drop media here to add it to the timeline</div>';return}for(const item of sorted){const label=document.createElement("div");label.className="track-label";label.textContent=item.name;labels.appendChild(label);const row=document.createElement("div");row.className="track-row";row.dataset.id=item.id;const clip=document.createElement("div");clip.className="clip "+(item.type==="video"?"video":item.type==="audio"?"audio":"")+(item.id===selectedId?" selected":"");clip.style.left=(item.startTime*scale)+"px";clip.style.width=Math.max(28,item.duration*scale)+"px";clip.textContent=(item.type==="model3D"?"◇ ":item.type==="video"?"▣ ":"♫ ")+item.name;clip.title=item.name;clip.onclick=()=>selectItem(item.id);clip.onpointerdown=e=>{if(e.button!==0)return;e.stopPropagation();selectItem(item.id);const startX=e.clientX,orig=item.startTime;clip.setPointerCapture(e.pointerId);const move=ev=>{item.startTime=Math.max(0,orig+(ev.clientX-startX)/scale);clip.style.left=item.startTime*scale+"px";markDirty()};const up=()=>{clip.removeEventListener("pointermove",move);clip.removeEventListener("pointerup",up);renderTimeline();syncScene()};clip.addEventListener("pointermove",move);clip.addEventListener("pointerup",up)};row.appendChild(clip);row.ondragover=e=>e.preventDefault();row.ondrop=e=>{e.preventDefault();const id=e.dataTransfer.getData("text/plain");const it=getItem(id);if(it){it.layer=item.layer;renderAll();markDirty()}};tracks.appendChild(row)}}
function renderProperties(){const el=$("properties"),item=getItem(selectedId);if(!item){el.innerHTML='<div class="empty-small">Select an item to inspect its properties.</div>';return}el.innerHTML="";const group=document.createElement("div");group.className="prop-group";group.innerHTML='<div class="prop-title">CLIP SETTINGS</div>';const fields=[["Name","name","text"],["Layer","layer","number"],["Start (s)","startTime","number"],["Duration (s)","duration","number"]];for(const [label,key,type] of fields){const row=document.createElement("div");row.className="prop-field";const l=document.createElement("label");l.textContent=label;const input=document.createElement("input");input.type=type;input.value=item[key];input.step=key==="layer"?"1":"0.1";input.addEventListener("change",()=>{item[key]=type==="number"?Number(input.value):input.value;item.startTime=Math.max(0,item.startTime);item.duration=Math.max(.1,item.duration);renderAll();syncScene();markDirty()});row.append(l,input);group.append(row)}el.append(group);if(item.type==="model3D"){const note=document.createElement("div");note.className="empty-small";note.textContent=(item.redPoints||[]).length+" red points · "+(item.motionTrack||[]).length+" motion samples";el.append(note)}}
function selectItem(id){selectedId=id;selectedObject=objects.get(id)||null;for(const [modelId,markers] of redMarkers)for(const marker of markers)marker.visible=modelId===id;renderAll();if(getItem(id)?.type==="model3D")openEditor();else closeEditor()}
function openEditor(){const item=getItem(selectedId);if(!item||item.type!=="model3D")return;$("modelPopover").classList.add("open");$("selectedModelName").textContent=item.name;for(const marker of redMarkers.get(item.id)||[])marker.visible=true}
function closeEditor(){$("modelPopover").classList.remove("open")}
function updatePlayhead(){const x=currentTime*zoom;$("playhead").style.left=x+"px";$("timeReadout").textContent=fmt(currentTime)}
function onPointerDown(e){
 if(e.button!==0)return;
 if(drawingMode){const rect=renderer.domElement.getBoundingClientRect();pointer.x=((e.clientX-rect.left)/rect.width)*2-1;pointer.y=-((e.clientY-rect.top)/rect.height)*2+1;raycaster.setFromCamera(pointer,camera);const hits=raycaster.intersectObject(builderRoot,true);const jointHit=hits.find(h=>h.object.userData.builderJoint);if(jointHit){selectBuilderJoint(jointHit.object.userData.builderJoint);selectBuilderPart(null);return}const partHit=hits.find(h=>h.object.isMesh&&h.object.userData.builderPart);if(partHit){
  const mesh=partHit.object;selectBuilderPart(mesh);
  const worldPos=mesh.getWorldPosition(new THREE.Vector3()),normal=camera.getWorldDirection(new THREE.Vector3()).normalize();
  const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(normal,worldPos);
  const hitPoint=raycaster.ray.intersectPlane(plane,new THREE.Vector3())||worldPos.clone();
  pointerDown={mode:"builderMove",target:mesh,plane,offset:worldPos.sub(hitPoint),pointerId:e.pointerId};
  orbit.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);return;
 }
 selectBuilderPart(null);return;}
 const rect=renderer.domElement.getBoundingClientRect();
 pointer.x=((e.clientX-rect.left)/rect.width)*2-1;pointer.y=-((e.clientY-rect.top)/rect.height)*2+1;
 raycaster.setFromCamera(pointer,camera);
 const candidates=[...objects].filter(([id,obj])=>getItem(id)?.type==="model3D"&&obj.visible).map(([,obj])=>obj);
 const allHits=raycaster.intersectObjects(candidates,true);
 const hits=allHits.filter(h=>!h.object.userData.paintOverlay&&!h.object.userData.jointId);
 // Test pivot handles first. A tiny red marker can otherwise be hidden by the
 // mesh/cap hit test, preventing the drag from ever entering pivot mode.
 for(const [id,obj] of objects){
  const markers=redMarkers.get(id)||[];
  if(!markers.length||!obj.visible)continue;
  const markerHit=raycaster.intersectObjects(markers,false)[0];
  if(markerHit?.object?.userData?.pivotGroup){
   selectItem(id);
   pointerDown={x:e.clientX,y:e.clientY,rotation:markerHit.object.userData.pivotGroup.rotation.clone(),target:markerHit.object.userData.pivotGroup,mode:"pivot"};
   orbit.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);return;
  }
 }
 if(!hits.length)return;
 if(tool==="cut"){try{performPlaneCut(hits[0])}catch(err){notify("Cut cancelled: "+err.message)}return}
 let root=hits[0].object;while(root.parent&&!objectsHas(root))root=root.parent;
 const id=[...objects].find(([,o])=>o===root)?.[0];if(!id)return;
 selectItem(id);
 if(tool==="paint"){paintMeshFaces(hits[0]);pointerDown={mode:"paint"};orbit.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);return}
 if(tool==="joint"){
  let jointTarget=hits[0].object;while(jointTarget&&jointTarget!==selectedObject&&!jointTarget.userData.paintedPart)jointTarget=jointTarget.parent;
  if(!jointTarget?.userData.paintedPart)jointTarget=hits[0].object;
  addJointAt(hits[0].point,jointTarget);return;
 }
 if(!selectedObject)return;
 // Clicking anywhere on a separated part also starts its pivot drag.
 let node=hits[0].object,pivotGroup=null;
 while(node&&node!==selectedObject){
  const marker=(redMarkers.get(id)||[]).find(m=>m.userData.pivotGroup===node);
  if(marker){pivotGroup=node;break}node=node.parent;
 }
 if(pivotGroup){
  pointerDown={x:e.clientX,y:e.clientY,rotation:pivotGroup.rotation.clone(),target:pivotGroup,mode:"pivot"};
  orbit.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);return;
 }
 pointerDown={x:e.clientX,y:e.clientY,position:selectedObject.position.clone(),rotation:selectedObject.rotation.clone(),mode:e.ctrlKey?"rotate":"move"};
 orbit.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);if(recording)recordLast=performance.now();
}
function objectsHas(o){return [...objects.values()].includes(o)}
function onPointerMove(e){
 if(pointerDown?.mode==="builderMove"){
  const rect=renderer.domElement.getBoundingClientRect();
  pointer.x=((e.clientX-rect.left)/rect.width)*2-1;pointer.y=-((e.clientY-rect.top)/rect.height)*2+1;
  raycaster.setFromCamera(pointer,camera);
  const hitPoint=raycaster.ray.intersectPlane(pointerDown.plane,new THREE.Vector3());
  if(hitPoint){
   const worldTarget=hitPoint.add(pointerDown.offset),localTarget=pointerDown.target.parent?pointerDown.target.parent.worldToLocal(worldTarget):worldTarget;
   pointerDown.target.position.copy(localTarget);pointerDown.target.updateMatrixWorld(true);
   if(builderSelectionHelper)builderSelectionHelper.update();
   markBuilderDirty();
  }
  return;
 }
 if(!pointerDown||!selectedObject)return;if(pointerDown.mode==="paint"){const rect=renderer.domElement.getBoundingClientRect();pointer.x=((e.clientX-rect.left)/rect.width)*2-1;pointer.y=-((e.clientY-rect.top)/rect.height)*2+1;raycaster.setFromCamera(pointer,camera);const hit=raycaster.intersectObject(selectedObject,true).find(h=>h.object.isMesh&&!h.object.userData.paintOverlay);if(hit)paintMeshFaces(hit);return}const dx=(e.clientX-pointerDown.x)*.012,dy=(e.clientY-pointerDown.y)*.012;if(pointerDown.mode==="pivot"){pointerDown.target.rotation.y=pointerDown.rotation.y+dx;pointerDown.target.rotation.x=pointerDown.rotation.x+dy;pointerDown.target.updateMatrix();pointerDown.target.updateMatrixWorld(true)}else if(pointerDown.mode==="rotate"){selectedObject.rotation.y=pointerDown.rotation.y+dx;selectedObject.rotation.x=pointerDown.rotation.x+dy}else{selectedObject.position.x=pointerDown.position.x+dx;selectedObject.position.y=Math.max(0,pointerDown.position.y-dy)}const item=getItem(selectedId);if(recording)captureMotion();else if(item&&item.motionTrack?.length<=1){item.position=selectedObject.position.toArray();item.rotation=[selectedObject.rotation.x,selectedObject.rotation.y,selectedObject.rotation.z];if(item.motionTrack?.[0]){item.motionTrack[0].position=[...item.position];item.motionTrack[0].rotation=[...item.rotation]}}markDirty()}
function onPointerUp(){const mode=pointerDown?.mode,changed=!!pointerDown&&mode!=="paint";if(pointerDown&&recording&&mode!=="builderMove")captureMotion();pointerDown=null;if(orbit)orbit.enabled=true;if(changed&&mode!=="builderMove")markDirty();}
function paintMeshFaces(hit){
 const mesh=hit.object;if(!mesh?.isMesh||mesh.isSkinnedMesh||mesh.isInstancedMesh||Object.keys(mesh.geometry?.morphAttributes||{}).length){notify("This mesh type cannot be safely separated with the paint tool");return}
 const g=mesh.geometry,pos=g.attributes.position,index=g.index;if(!pos||!Number.isInteger(hit.faceIndex)){notify("Select a regular mesh surface");return}
 const faceCount=Math.floor((index?index.count:pos.count)/3),localHit=mesh.worldToLocal(hit.point.clone());
 if(!g.boundingSphere)g.computeBoundingSphere();const radius=Math.max(g.boundingSphere?.radius||.01,.001)*.12;
 const selected=paintedFaces.get(mesh)||new Set();let added=0;
 for(let f=0;f<faceCount;f++){
  const ids=[0,1,2].map(k=>index?index.getX(f*3+k):f*3+k);
  const a=new THREE.Vector3().fromBufferAttribute(pos,ids[0]),b=new THREE.Vector3().fromBufferAttribute(pos,ids[1]),c=new THREE.Vector3().fromBufferAttribute(pos,ids[2]);
  const closest=new THREE.Triangle(a,b,c).closestPointToPoint(localHit,new THREE.Vector3());
  if(closest.distanceTo(localHit)<=radius&&!selected.has(f)){selected.add(f);added++}
 }
 selected.add(hit.faceIndex);paintedFaces.set(mesh,selected);
 let overlay=paintOverlays.get(mesh);if(overlay){mesh.remove(overlay);overlay.geometry.dispose()}
 overlay=new THREE.Mesh(geometryForFaces(g,[...selected]),new THREE.MeshBasicMaterial({color:0x35d9ff,transparent:true,opacity:.48,side:THREE.DoubleSide,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2}));
 overlay.userData.paintOverlay=true;overlay.renderOrder=20;mesh.add(overlay);paintOverlays.set(mesh,overlay);
 $("paintHelp").textContent="Marked "+selected.size+" triangles on "+(mesh.name||"mesh")+". Paint the full part, including its connection, then separate.";
 notify(added?"Marked "+added+" additional surface triangles":"Surface point marked");
}
function geometryForFaces(source,faceList){
 const out=new THREE.BufferGeometry(),index=source.index;
 for(const [name,attr] of Object.entries(source.attributes)){
  const values=[],ArrayType=(attr.data?.array||attr.array).constructor;
  for(const f of faceList)for(let k=0;k<3;k++){const vi=index?index.getX(f*3+k):f*3+k;for(let j=0;j<attr.itemSize;j++)values.push(attr.getComponent(vi,j))}
  out.setAttribute(name,new THREE.BufferAttribute(new ArrayType(values),attr.itemSize,attr.normalized));
 }
 let start=0,last=null;for(let i=0;i<faceList.length;i++){const f=faceList[i],mi=source.groups.find(gr=>f*3>=gr.start&&f*3<gr.start+gr.count)?.materialIndex??0;if(last===null)last=mi;else if(mi!==last){out.addGroup(start,i*3-start,last);start=i*3;last=mi}}if(last!==null)out.addGroup(start,faceList.length*3-start,last);
 if(!out.attributes.normal)out.computeVertexNormals();out.computeBoundingSphere();out.computeBoundingBox();return out;
}
function boundaryLoopsForFaces(source,faceList){
 const pos=source.attributes.position,index=source.index,edgeCounts=new Map(),points=new Map();
 const keyFor=v=>{const p=new THREE.Vector3().fromBufferAttribute(pos,v);return [Math.round(p.x*1e6),Math.round(p.y*1e6),Math.round(p.z*1e6)].join(",")};
 for(const f of faceList){
  const ids=[0,1,2].map(k=>index?index.getX(f*3+k):f*3+k);
  for(let k=0;k<3;k++){const a=ids[k],b=ids[(k+1)%3],ka=keyFor(a),kb=keyFor(b);if(ka===kb)continue;const key=ka<kb?ka+"|"+kb:kb+"|"+ka;const old=edgeCounts.get(key);if(old)old.count++;else{edgeCounts.set(key,{a:ka,b:kb,count:1});points.set(ka,new THREE.Vector3().fromBufferAttribute(pos,a));points.set(kb,new THREE.Vector3().fromBufferAttribute(pos,b))}}
 }
 const adjacency=new Map();for(const e of edgeCounts.values())if(e.count===1){if(!adjacency.has(e.a))adjacency.set(e.a,[]);if(!adjacency.has(e.b))adjacency.set(e.b,[]);adjacency.get(e.a).push(e.b);adjacency.get(e.b).push(e.a)}
 if(!adjacency.size)return [];
 for(const neighbors of adjacency.values())if(neighbors.length!==2)return null;
 const visited=new Set(),loops=[];
 for(const start of adjacency.keys()){if(visited.has(start))continue;const loop=[];let prev=null,current=start;while(true){if(visited.has(current)){if(current!==start)return null;break}visited.add(current);loop.push(points.get(current));const ns=adjacency.get(current),next=ns[0]===prev?ns[1]:ns[0];prev=current;current=next;if(current===start)break;if(loop.length>adjacency.size+1)return null}if(loop.length<3)return null;loops.push(loop)}
 return loops;
}
function makeBoundaryCapGeometry(loops){
 const positions=[];
 for(const loop of loops){
  if(!loop||loop.length<3)continue;
  // Compute a stable projection plane from the polygon boundary.
  const normal=new THREE.Vector3();
  for(let i=0;i<loop.length;i++){
   const a=loop[i],b=loop[(i+1)%loop.length];
   normal.x+=(a.y-b.y)*(a.z+b.z);
   normal.y+=(a.z-b.z)*(a.x+b.x);
   normal.z+=(a.x-b.x)*(a.y+b.y);
  }
  if(normal.lengthSq()<1e-14)continue;
  normal.normalize();
  const origin=loop[0].clone();
  let u=null;
  for(let i=1;i<loop.length;i++){
   const edge=loop[i].clone().sub(origin);
   edge.addScaledVector(normal,-edge.dot(normal));
   if(edge.lengthSq()>1e-12){u=edge.normalize();break}
  }
  if(!u)continue;
  const v=new THREE.Vector3().crossVectors(normal,u).normalize();
  const contour=loop.map(p=>{const d=p.clone().sub(origin);return new THREE.Vector2(d.dot(u),d.dot(v))});
  // Ear-clipping triangulation handles concave cut outlines; a center fan
  // can leave holes whenever the polygon is not convex.
  const triangles=THREE.ShapeUtils.triangulateShape(contour,[]);
  if(!triangles||!triangles.length)continue;
  for(const tri of triangles)for(const idx of tri){
   const p=loop[idx];positions.push(p.x,p.y,p.z);
  }
 }
 if(!positions.length)return null;
 const g=new THREE.BufferGeometry();
 g.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
 g.computeVertexNormals();g.computeBoundingBox();g.computeBoundingSphere();
 return g;
}
function separatePaintedPart(){
 // Preserve the complete pre-cut topology so Undo can restore it even if the
 // original geometry is disposed after a successful split.
 clearTimeout(historyTimer);captureHistorySnapshot();
 notify("Unsafe operation blocked: painted surface patches are not complete limbs. Use Undo to restore the model. A true closed-loop mesh cut is required before separation can be enabled.");return;
 const entries=[...paintedFaces.entries()].filter(([mesh,faces])=>mesh.parent&&faces.size>0);if(entries.length!==1){notify(entries.length?"Separate one mesh at a time":"Paint a region on the model first");return}
 const [mesh,selected]=entries[0],g=mesh.geometry,index=g.index,faceCount=Math.floor((index?index.count:g.attributes.position.count)/3);if(selected.size>=faceCount){notify("The whole mesh is marked. Paint a smaller region first");return}
 const picked=[...selected].filter(f=>f>=0&&f<faceCount).sort((a,b)=>a-b),remaining=Array.from({length:faceCount},(_,i)=>i).filter(f=>!selected.has(f));if(!picked.length||!remaining.length)return;
 const loops=boundaryLoopsForFaces(g,picked);if(!loops||!loops.length){notify("The painted edge is not a clean closed loop. Paint a continuous region around the part's connection and try again.");return}
 const capGeometry=makeBoundaryCapGeometry(loops);if(!capGeometry){notify("Could not build a stable cut surface. Adjust the painted boundary and try again.");return}
 const parent=mesh.parent,container=new THREE.Group();container.name=(mesh.name||"Mesh")+" — separated";mesh.updateMatrix();container.matrix.copy(mesh.matrix);container.matrixAutoUpdate=false;container.matrixWorldNeedsUpdate=true;container.visible=mesh.visible;container.userData={manualMeshSplit:true,closedCut:true};
 const rest=new THREE.Mesh(geometryForFaces(g,remaining),mesh.material);rest.name=(mesh.name||"Mesh")+" — body";rest.castShadow=mesh.castShadow;rest.receiveShadow=mesh.receiveShadow;
 const part=new THREE.Mesh(geometryForFaces(g,picked),mesh.material);part.name=(mesh.name||"Mesh")+" — painted part";part.castShadow=mesh.castShadow;part.receiveShadow=mesh.receiveShadow;part.userData.paintedPart=true;
 const sourceCapMaterial=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;const capMaterial=sourceCapMaterial.clone();capMaterial.side=THREE.DoubleSide;
 const partCap=new THREE.Mesh(capGeometry.clone(),capMaterial);partCap.name="Part cut cap";partCap.userData.cutCap=true;partCap.castShadow=true;partCap.receiveShadow=true;part.add(partCap);
 const bodyCap=new THREE.Mesh(capGeometry.clone(),capMaterial);bodyCap.name="Body cut cap";bodyCap.userData.cutCap=true;bodyCap.castShadow=true;bodyCap.receiveShadow=true;rest.add(bodyCap);
 // Do not add a spherical connector: it obscures the limb and pivot.
 container.add(rest,part);parent.add(container);parent.remove(mesh);capGeometry.dispose();g.dispose();paintedFaces.delete(mesh);const overlay=paintOverlays.get(mesh);if(overlay){overlay.geometry.dispose();overlay.material.dispose();paintOverlays.delete(mesh)}tool="select";$("paintPartTool").classList.remove("active");$("selectTool").classList.add("active");markDirty();notify("Separated the part and sealed the cut surface. Add a red pivot point to rotate it.");
}
function addJointAt(point,partMesh=null){const item=getItem(selectedId);if(!item||!selectedObject)return;selectedObject.updateWorldMatrix(true,true);const id="joint_"+((item.redPoints||[]).length+1);const worldPoint=point.clone();const local=selectedObject.worldToLocal(worldPoint.clone());let pivotGroup=null;if(partMesh&&partMesh!==selectedObject){partMesh.updateWorldMatrix(true,false);const worldMatrix=partMesh.matrixWorld.clone();pivotGroup=new THREE.Group();pivotGroup.name=id;pivotGroup.position.copy(local);selectedObject.add(pivotGroup);selectedObject.updateWorldMatrix(true,true);pivotGroup.updateWorldMatrix(true,false);if(partMesh.parent)partMesh.parent.remove(partMesh);pivotGroup.add(partMesh);pivotGroup.updateWorldMatrix(true,false);const relative=new THREE.Matrix4().copy(pivotGroup.matrixWorld).invert().multiply(worldMatrix);partMesh.matrix.copy(relative);partMesh.matrixAutoUpdate=false;partMesh.matrixWorldNeedsUpdate=true;partMesh.updateWorldMatrix(true,true)}item.redPoints=item.redPoints||[];item.redPoints.push({jointId:id,position:local.toArray(),partId:partMesh?.name||null});selectedObject.updateWorldMatrix(true,true);const worldScale=selectedObject.getWorldScale(new THREE.Vector3());const bounds=new THREE.Box3().setFromObject(selectedObject);const modelSize=bounds.getSize(new THREE.Vector3()).length();const worldRadius=clamp(modelSize*.006,.012,.03);const localRadius=worldRadius/Math.max(.0001,Math.abs(worldScale.x));const marker=new THREE.Mesh(new THREE.SphereGeometry(localRadius,12,8),new THREE.MeshBasicMaterial({color:0xff303f,depthTest:false,depthWrite:false}));marker.position.set(0,0,0);marker.renderOrder=999;marker.frustumCulled=false;marker.visible=true;marker.userData={jointId:id,pivotGroup};if(pivotGroup){pivotGroup.add(marker)}else{marker.position.copy(local);selectedObject.add(marker)}if(!redMarkers.has(item.id))redMarkers.set(item.id,[]);redMarkers.get(item.id).push(marker);markDirty();notify(pivotGroup?"Pivot attached to selected model part":"Pivot point placed")}
function captureMotion(){const item=getItem(selectedId);if(!item||!selectedObject)return;const t=Math.max(0,currentTime-item.startTime);const joints={};for(const marker of redMarkers.get(item.id)||[]){if(marker.userData.pivotGroup)joints[marker.userData.jointId]=[marker.userData.pivotGroup.rotation.x,marker.userData.pivotGroup.rotation.y,marker.userData.pivotGroup.rotation.z]}const sample={time:t,position:selectedObject.position.toArray(),rotation:[selectedObject.rotation.x,selectedObject.rotation.y,selectedObject.rotation.z],joints};if(t>item.duration){item.duration=t;recalculateDuration();renderTimeline()}const last=item.motionTrack[item.motionTrack.length-1];if(last&&t-last.time<.04){item.motionTrack[item.motionTrack.length-1]=sample;return}item.motionTrack.push(sample);item.motionTrack.sort((a,b)=>a.time-b.time);item.motionTrack=smoothTrack(item.motionTrack);renderJSON()}
function smoothTrack(track){if(track.length<3)return track;const copy=track.map(x=>({...x,position:[...x.position],rotation:[...x.rotation]}));for(let i=1;i<copy.length-1;i++){for(let k=0;k<3;k++){copy[i].position[k]=track[i-1].position[k]*.2+track[i].position[k]*.6+track[i+1].position[k]*.2;copy[i].rotation[k]=track[i-1].rotation[k]*.2+track[i].rotation[k]*.6+track[i+1].rotation[k]*.2}}return copy}
function startRecording(){const item=getItem(selectedId);if(!item||item.type!=="model3D"){notify("Select a 3D model first");return}if(currentTime<item.startTime)currentTime=item.startTime;recording=true;recordStart=currentTime;item.motionTrack=[];captureMotion();playing=true;$("playPause").textContent="Ⅱ";$("recordMotion").disabled=true;$("stopRecord").disabled=false;syncScene();notify("Motion recording started — timeline is running")}
function stopRecording(){const item=getItem(selectedId);if(item)captureMotion();recording=false;playing=false;$("playPause").textContent="▶";for(const audio of audioElements.values())audio.pause();for(const video of videoElements.values())video.pause();$("recordMotion").disabled=false;$("stopRecord").disabled=true;markDirty();notify("Motion saved")}
function togglePlay(){playing=!playing;$("playPause").textContent=playing?"Ⅱ":"▶";if(playing){syncScene()}else{for(const a of audioElements.values())a.pause();for(const v of videoElements.values())v.pause()}}
function saveJSON(){const blob=new Blob([JSON.stringify(project,null,2)],{type:"application/json"});download(blob,"monkey-vid-project.json");$("saveState").textContent="All changes saved"}
function clearProjectScene(){for(const obj of objects.values())scene.remove(obj);for(const el of videoElements.values()){el.pause();if(el.parentNode)el.parentNode.removeChild(el)}for(const el of audioElements.values())el.pause();for(const url of mediaURLs.values())URL.revokeObjectURL(url);objects.clear();videoElements.clear();audioElements.clear();mediaURLs.clear();redMarkers.clear();selectedId=null;selectedObject=null;closeEditor()}
async function restoreProjectMedia(files){const byName=new Map([...files].map(f=>[f.name.toLowerCase(),f]));let restored=0;for(const item of project.timeline){const file=byName.get(String(item.src||item.name).toLowerCase())||byName.get(String(item.name).toLowerCase());if(!file)continue;try{if(item.type==="model3D")await loadModel(file,item);else{mediaURLs.set(item.id,URL.createObjectURL(file));addItem(item,new THREE.Group());restored++}if(item.type==="model3D")restored++}catch(err){notify("Could not restore "+item.name+": "+err.message)}}renderAll();syncScene(true);notify(restored+" media item(s) restored")}
function download(blob,name){const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
let exportDrawing=false;
function drawExportFrame(canvas,ctx){if(!exportDrawing)return;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(renderer.domElement,0,0,canvas.width,canvas.height);const videos=project.timeline.filter(x=>x.type==="video").sort((a,b)=>a.layer-b.layer);for(const item of videos){const video=videoElements.get(item.id);if(!video||video.readyState<2||video.style.display==="none")continue;const vw=video.videoWidth||1,vh=video.videoHeight||1,scale=Math.min(canvas.width/vw,canvas.height/vh),w=vw*scale,h=vh*scale;ctx.drawImage(video,(canvas.width-w)/2,(canvas.height-h)/2,w,h)}requestAnimationFrame(()=>drawExportFrame(canvas,ctx))}
async function exportVideo(){if(!window.MediaRecorder||!HTMLCanvasElement.prototype.captureStream){notify("Video export is not supported in this browser");return}const canvas=document.createElement("canvas");canvas.width=renderer.domElement.width;canvas.height=renderer.domElement.height;const ctx=canvas.getContext("2d");const stream=canvas.captureStream(30);project.exportCameraAngle={position:camera.position.toArray(),target:orbit.target.toArray(),rotation:[camera.rotation.x,camera.rotation.y,camera.rotation.z]};markDirty();const recorder=new MediaRecorder(stream,{mimeType:MediaRecorder.isTypeSupported("video/webm;codecs=vp9")?"video/webm;codecs=vp9":"video/webm"});const chunks=[];recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};recorder.onstop=()=>{exportDrawing=false;download(new Blob(chunks,{type:"video/webm"}),"sandstudio-monkey-vid.webm");playing=false;$("playPause").textContent="▶";for(const audio of audioElements.values())audio.pause();for(const video of videoElements.values())video.pause();currentTime=0;syncScene();notify("Video export complete")};currentTime=0;syncScene();playing=true;$("playPause").textContent="Ⅱ";exportDrawing=true;drawExportFrame(canvas,ctx);recorder.start();const stopAt=Math.max(1,duration)*1000;setTimeout(()=>{if(recorder.state!=="inactive")recorder.stop()},stopAt);notify("Recording the complete viewport to WebM…")}
let activeExtensionFrame=null,activeExtensionPermissions=[];
function escapeScript(text){return text.split("</script").join("<\\/script")}
function getExtensionDomains(value){const raw=Array.isArray(value)?value:(value&&Array.isArray(value.domains)?value.domains:[]);const domains=[];for(const entry of raw){try{const u=new URL(String(entry).includes("://")?String(entry):"https://"+entry);if(u.protocol==="https:"||u.protocol==="http:")domains.push(u.origin)}catch{}}return [...new Set(domains)]}
async function loadMseExtension(file){try{const JSZip=(await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm")).default;const zip=await JSZip.loadAsync(file);const manifestFile=zip.file("manifest.json"),mainFile=zip.file("main.js");if(!manifestFile||!mainFile)throw Error("An MSE extension must contain manifest.json and main.js");const manifest=JSON.parse(await manifestFile.async("string"));const main=await mainFile.async("string");const uiFile=zip.file("ui.html"),styleFile=zip.file("style.css");const ui=uiFile?await uiFile.async("string"):"<main style='font:14px system-ui;padding:20px;color:#222'><h2>"+String(manifest.name||"MSE Extension")+"</h2><p>Extension is running. It can communicate with the project through window.mse.</p></main>";const style=styleFile?await styleFile.async("string"):"";const requested=Array.isArray(manifest.permissions)?manifest.permissions:[];const domains=getExtensionDomains(manifest.network_access);const permissionText=["Extension: "+(manifest.name||file.name),"Requested permissions: "+(requested.join(", ")||"None"),"Network access: "+(domains.join(", ")||"None")].join("\\n");if(!confirm("Allow this extension to run?\\n\\n"+permissionText))return;const frame=$("extensionFrame");activeExtensionFrame=frame;activeExtensionPermissions=requested;$("extensionTitle").textContent=manifest.name||file.name;const connect=domains.length?domains.join(" "):"'none'";const bridge=`window.mse={read_timeline:()=>request("read_timeline"),write_json:document=>request("write_json",{document}),read_model_sources:()=>request("read_model_sources"),write_model_sources:sources=>request("write_model_sources",{sources}),read_rig:()=>request("read_rig"),write_rig:rig=>request("write_rig",{rig})};let seq=0;const pending=new Map();function request(action,payload={}){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});parent.postMessage({channel:"sandstudio-mse",id,action,...payload},"*");setTimeout(()=>{if(pending.has(id)){pending.delete(id);reject(new Error("Host API timed out"))}},10000)})}window.addEventListener("message",event=>{const m=event.data;if(!m||m.channel!=="sandstudio-mse-result")return;const p=pending.get(m.id);if(!p)return;pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.result)});`;
const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src "+connect;
frame.srcdoc="<!doctype html><html><head><meta charset='utf-8'><meta http-equiv='Content-Security-Policy' content='"+csp+"'><style>"+style+"</style></head><body>"+ui+"<script>"+bridge+"</script><script>"+escapeScript(main)+"</script></body></html>";$("extensionHost").classList.add("open");notify("Extension loaded in sandbox")}catch(err){notify("Extension error: "+err.message)}}
function handleExtensionMessage(event){const m=event.data;if(!activeExtensionFrame||event.source!==activeExtensionFrame.contentWindow||!m||m.channel!=="sandstudio-mse")return;let result=null,error=null;try{if(!activeExtensionPermissions.includes(m.action))throw Error("Extension permission not granted: "+m.action);if(m.action==="read_timeline")result=JSON.parse(JSON.stringify(project.timeline));
else if(m.action==="read_model_sources"){result={obj:$("builderOBJText").value,mtl:$("builderMTLText").value}}
else if(m.action==="write_model_sources"){const src=m.sources;if(!src||typeof src!=="object"||typeof src.obj!=="string"||typeof src.mtl!=="string")throw Error("sources must contain string fields obj and mtl");if(src.obj.length>12000000||src.mtl.length>4000000)throw Error("Model source exceeds the size limit");$("builderOBJText").value=src.obj;$("builderMTLText").value=src.mtl;markBuilderDirty();result={success:true,objCharacters:src.obj.length,mtlCharacters:src.mtl.length}}
else if(m.action==="read_rig"){result={joints:[...builderJoints.entries()].map(([name,b])=>({name,parent:b.parent?.name||null,position:b.position.toArray(),rotation:[b.rotation.x,b.rotation.y,b.rotation.z]}))}}
else if(m.action==="write_rig"){const rig=m.rig;if(!builderRoot||!rig||!Array.isArray(rig.joints))throw Error("Open a model in Model drawing and provide rig.joints");for(const entry of rig.joints){if(!entry||typeof entry.name!=="string"||!Array.isArray(entry.rotation)||entry.rotation.length!==3)throw Error("Each joint needs name and a three-number rotation");const bone=builderJoints.get(entry.name);if(!bone)throw Error("Unknown joint: "+entry.name);if(entry.rotation.some(v=>!Number.isFinite(v)))throw Error("Joint rotations must be finite numbers");bone.rotation.set(entry.rotation[0],entry.rotation[1],entry.rotation[2])}if(rig.joints.length){selectBuilderJoint(rig.joints[0].name);markBuilderDirty()}result={success:true,updated:rig.joints.length}}
else if(m.action==="write_json"){const doc=m.document;if(!doc||!Array.isArray(doc.timeline))throw Error("Invalid project JSON: timeline must be an array");clearProjectScene();project.projectVersion=doc.projectVersion||"1.0";project.exportCameraAngle=doc.exportCameraAngle||project.exportCameraAngle;project.timeline=doc.timeline.map(x=>({...x}));for(const item of project.timeline){if(item.type==="model3D"){const placeholder=new THREE.Group();placeholder.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x8069ed,wireframe:true})));placeholder.position.fromArray(item.position||[0,1,0]);placeholder.rotation.set(...(item.rotation||[0,0,0]));objects.set(item.id,placeholder);scene.add(placeholder)}}recalculateDuration();renderAll();syncScene(true);markDirty();result={success:true,mediaMustBeRelinked:true}}else throw Error("Unknown extension API action")}catch(err){error=err.message}activeExtensionFrame.contentWindow.postMessage({channel:"sandstudio-mse-result",id:m.id,result,error},"*")}
function addDropHandlers(){const host=$("viewportWrap");host.addEventListener("dragover",e=>e.preventDefault());host.addEventListener("drop",e=>{e.preventDefault();const files=[...e.dataTransfer.files];for(const f of files){const ext=f.name.split(".").pop().toLowerCase();if(["glb","gltf","obj"].includes(ext))loadModel(f).catch(err=>notify("Model load failed: "+err.message));else if(f.type.startsWith("video/"))importVideo(f);else if(f.type.startsWith("audio/"))importAudio(f)}})}
function wire(){ $("toggleRightPanel").onclick=()=>{const hidden=$("rightPanel").hidden=!$("rightPanel").hidden;$("workspace").classList.toggle("right-panel-hidden",hidden);$("toggleRightPanel").textContent=hidden?"Show code panel ▶":"Hide code panel ◀";$("toggleRightPanel").setAttribute("aria-expanded",String(!hidden));}; $("undoAction").onclick=undo;$("redoAction").onclick=redo;window.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&e.key.toLowerCase()==="z"){e.preventDefault();undo()}else if((e.ctrlKey||e.metaKey)&&(e.key.toLowerCase()==="y"||(e.shiftKey&&e.key.toLowerCase()==="z"))){e.preventDefault();redo()}}); $("drawingTab").onclick=()=>drawingMode?closeDrawingMode():openDrawingMode();$("builderJointSelect").onchange=e=>selectBuilderJoint(e.target.value);$("builderAddJoint").onclick=addBuilderJoint;$("builderSelectPart").onclick=()=>{document.querySelectorAll(".paint3d-toolbox .paint-tool").forEach(b=>b.classList.remove("active"));$("builderSelectPart").classList.add("active");selectBuilderPart(null)};const addShape=(kind,id)=>{$(id).onclick=()=>{addBuilderShape(kind);document.querySelectorAll(".paint3d-toolbox .paint-tool").forEach(b=>b.classList.remove("active"));$("builderSelectPart").classList.add("active")}};addShape("sphere","builderAddSphere");addShape("capsule","builderAddCapsule");addShape("box","builderAddBox");addShape("cone","builderAddCone");addShape("cylinder","builderAddCylinder");addShape("torus","builderAddTorus");$("builderColor").oninput=e=>recolorBuilderSelection(e.target.value);document.querySelectorAll(".paint-swatches button").forEach(b=>b.onclick=()=>{$("builderColor").value=b.dataset.color;recolorBuilderSelection(b.dataset.color)});$("builderDuplicate").onclick=duplicateBuilderSelection;$("builderDelete").onclick=deleteBuilderSelection;for(const axis of ["x","y","z"]){$("builderPos"+axis.toUpperCase()).onchange=updateBuilderPartTransform;$("builderScale"+axis.toUpperCase()).onchange=updateBuilderPartTransform}$("builderAddProject").onclick=addRigToProject;$("builderExport").onclick=exportRigGLB;$("builderAddOBJ").onclick=addOBJToSelectedJoint;$("builderConvertOBJ").onclick=convertBuilderOBJToGLB;for(const axis of ["x","y","z"])$("builder"+axis.toUpperCase()).oninput=e=>updateBuilderRotation(axis,e.target.value);$("importModel").onclick=$("emptyImport").onclick=()=>$("modelFiles").click();$("addAsset").onclick=()=>$("modelFiles").click();$("importVideo").onclick=()=>$("videoFiles").click();$("importAudio").onclick=()=>$("audioFiles").click();$("modelFiles").onchange=async e=>{for(const f of e.target.files){const ext=f.name.split(".").pop().toLowerCase();if(["glb","gltf","obj"].includes(ext))try{await loadModel(f)}catch(err){notify("Could not load "+f.name+": "+err.message)}}e.target.value=""};$("videoFiles").onchange=e=>{for(const f of e.target.files)importVideo(f);e.target.value=""};$("audioFiles").onchange=e=>{for(const f of e.target.files)importAudio(f);e.target.value=""};$("openExtension").onclick=()=>$("extensionFile").click();$("extensionFile").onchange=e=>{const f=e.target.files[0];if(f)loadMseExtension(f);e.target.value=""};$("closeExtension").onclick=()=>{$("extensionHost").classList.remove("open");$("extensionFrame").srcdoc="";activeExtensionFrame=null;activeExtensionPermissions=[]};window.addEventListener("message",handleExtensionMessage);$("saveProject").onclick=saveJSON;$("openProject").onclick=()=>$("projectFile").click();$("projectFile").onchange=async e=>{const f=e.target.files[0];if(!f)return;try{const data=JSON.parse(await f.text());if(!Array.isArray(data.timeline))throw Error("Invalid project file");clearProjectScene();project.projectVersion=data.projectVersion||"1.0";project.exportCameraAngle=data.exportCameraAngle||{x:0,y:0,z:0};project.timeline=data.timeline.map(x=>({...x}));for(const it of project.timeline){const placeholder=new THREE.Group();if(it.type==="model3D"){placeholder.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x8069ed,wireframe:true})));placeholder.position.fromArray(it.position||[0,1,0]);placeholder.rotation.set(...(it.rotation||[0,0,0]));}objects.set(it.id,placeholder);scene.add(placeholder)}recalculateDuration();renderAll();syncScene(true);$("projectMediaFiles").click();notify("Project opened. Select its original media files to reconnect them.")}catch(err){notify("Could not open project: "+err.message)}e.target.value=""};$("projectMediaFiles").onchange=e=>{restoreProjectMedia(e.target.files);e.target.value=""};$("copyJson").onclick=()=>navigator.clipboard?.writeText(JSON.stringify(project,null,2)).then(()=>notify("JSON copied")).catch(()=>notify("Clipboard unavailable"));$("playPause").onclick=togglePlay;$("toStart").onclick=()=>{currentTime=0;syncScene(true)};$("toEnd").onclick=()=>{currentTime=duration;syncScene(true)};$("zoomIn").onclick=()=>{zoom=Math.min(240,zoom+20);$("zoomLabel").textContent=zoom+"%";renderTimeline()};$("zoomOut").onclick=()=>{zoom=Math.max(40,zoom-20);$("zoomLabel").textContent=zoom+"%";renderTimeline()};$("recordMotion").onclick=startRecording;$("stopRecord").onclick=stopRecording;$("closeEditor").onclick=closeEditor;$("addRedPoint").onclick=()=>{tool="joint";$("jointTool").classList.add("active");notify("Click a point on the model to place a red point")};$("resetModel").onclick=()=>{if(!selectedObject)return;selectedObject.position.set(0,1,0);selectedObject.rotation.set(0,0,0);markDirty()};$("selectTool").onclick=()=>{tool="select";$("selectTool").classList.add("active");$("jointTool").classList.remove("active");$("paintPartTool").classList.remove("active")};$("jointTool").onclick=()=>{tool="joint";$("jointTool").classList.add("active");$("selectTool").classList.remove("active");$("paintPartTool").classList.remove("active")};$("paintPartTool").onclick=()=>{tool="paint";$("paintPartTool").classList.add("active");$("jointTool").classList.remove("active");$("selectTool").classList.remove("active");notify("Paint the limb surface from every side, including around its connection to the body.")};$("cutPlaneTool").onclick=()=>{tool="cut";document.querySelectorAll(".tool-btn").forEach(b=>b.classList.remove("active"));$("cutPlaneTool").classList.add("active");$("paintHelp").textContent="Orbit until the limb base faces you, then click the cut location. The cut follows the current view direction.";notify("Cut plane: aim at limb base and click once.")};$("separatePart").onclick=separatePaintedPart;$("frameAll").onclick=()=>{if(!selectedObject)return;const box=new THREE.Box3().setFromObject(selectedObject),center=box.getCenter(new THREE.Vector3());orbit.target.copy(center);camera.position.copy(center.clone().add(new THREE.Vector3(0,2,7)))};$("exportVideo").onclick=exportVideo;addDropHandlers();$("timelineScroll").addEventListener("click",e=>{if(e.target.closest(".clip"))return;const rect=$("timelineInner").getBoundingClientRect();currentTime=clamp((e.clientX-rect.left)/(zoom),0,duration);syncScene(true)})}
init3D();wire();renderAll();renderJSON();captureHistorySnapshot();