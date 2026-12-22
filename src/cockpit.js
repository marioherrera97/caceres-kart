import { mat4, clamp } from './math.js';
import { loadGLB } from './gltf.js';

// Instruments share one persistent texture. Only the LCD changes during a lap.
function instrument(renderer) {
  const panel = document.createElement('canvas');
  panel.width = 512; panel.height = 224;
  const g = panel.getContext('2d');
  const texture = renderer.createTexture(panel, { mipmaps: false });
  const tex = renderer.material({ base: texture });
  const vertices = [];
  for (const [u,v] of [[0,0],[1,0],[1,1],[0,1]]) {
    vertices.push(.055 - .11*u, .101 - .048*v, -.030, 0,0,-1,u,v,1,1,1);
  }
  const mesh = renderer.createMesh(new Float32Array(vertices), new Uint16Array([0,1,2,0,2,3]));
  const gradient = g.createLinearGradient(0,0,30,224);
  gradient.addColorStop(0,'#eef5dd'); gradient.addColorStop(1,'#a5bba9');
  let last = -Infinity;
  return (list, model, kart, lap, time) => {
    if (time < last || time-last >= .066) {
      last = time;
      g.fillStyle = gradient; g.fillRect(0,0,512,224);
      g.fillStyle = '#0a100f'; g.fillRect(0,0,512,40);
      for (let i=0; i<16; i++) {
        g.fillStyle = kart.rpm < 2500+i*235 ? '#283432' : i<9 ? '#38fc91' : i<13 ? '#ffda25' : '#ff3420';
        g.fillRect(6+31.5*i,7,26,25);
      }
      g.fillStyle = '#12201f'; g.textAlign = 'center';
      g.font = 'bold 154px Arial'; g.fillText(Math.round(kart.speed*3.6),119,171);
      g.font = 'bold 32px Arial'; g.fillText('km/h',119,207);
      g.fillRect(233,48,4,166); g.fillRect(245,132,260,3);
      g.font = 'bold 56px monospace'; g.fillText(Math.round(kart.rpm/10)*10,375,124);
      g.font = 'bold 29px Arial'; g.fillText('RPM',375,72);
      g.font = 'bold 56px monospace'; g.fillText('LAP '+String(lap || 1).padStart(2,'0'),374,196);
      // Matte cover glass with the top lip shading the edge of the LCD.
      const shade = g.createLinearGradient(0,40,0,65);
      shade.addColorStop(0,'rgba(0,12,17,.4)'); shade.addColorStop(1,'rgba(0,12,17,0)');
      g.fillStyle = shade; g.fillRect(0,40,512,25);
      g.fillStyle = 'rgba(248,252,255,.07)';
      g.beginPath(); g.moveTo(0,0); g.lineTo(420,0); g.lineTo(80,224); g.lineTo(0,224); g.fill();
      renderer.updateTexture(texture, panel);
    }
    list.push({mesh,model,tex,mode:8,rough:.27,shadow:false});
  };
}

// A sleeve runs along local +Y. Stretch between the moving wrist and bent elbow.
function sleeveFrame(wheel, side) {
  const [x,y,z] = mat4.transformPoint(wheel,side*.182,-.019,-.099);
  const lift = clamp(y - .55, -.13, .15);
  const dx = side*(.262 + lift*.3)-x, dy = .371 + lift*.52-y, dz = -.023 - lift*.25-z;
  const length = Math.hypot(dx,dy,dz);
  const rot = mat4.axisAngle(dz,0,-dx,Math.acos(clamp(dy/length,-1,1)));
  const m = mat4.multiply(rot, mat4.scaling(1,length/.235,1));
  m[12]=x; m[13]=y; m[14]=z;
  return m;
}

export async function loadCockpit(renderer) {
  const asset = await loadGLB('./assets/cockpit.glb');
  const tex = renderer.material({base:renderer.createTexture(asset.images[0])});
  const display = instrument(renderer);
  const finish = {
    alcantara:[.91,0], thread:[.79,0], gloves:[.72,0], metal:[.32,.68],
    trim:[.43,.07], sleeve_L:[.82,0], sleeve_R:[.82,0],
  };
  const parts = Object.entries(finish).map(([name,[rough,metal]]) => {
    const {vertices,indices} = asset.nodes[name].mesh[0];
    const side = name === 'sleeve_L' ? 1 : name === 'sleeve_R' ? -1 : 0;
    return {mesh:renderer.createMesh(vertices,indices),rough,metal,side};
  });
  const pivot = mat4.multiply(mat4.translation(0,.54,.28),mat4.rotationX(.32));
  return (list, body, kart, lap, time) => {
    const wheel = mat4.multiply(pivot, mat4.rotationZ(-kart.steer*2.2));
    const model = mat4.multiply(body,wheel);
    for (const {mesh,rough,metal,side} of parts) {
      list.push({mesh,rough,metal,tex,mode:rough > .7 ? 9 : 1,shadow:false,
        model:side ? mat4.multiply(body,sleeveFrame(wheel,side)) : model});
    }
    display(list,model,kart,lap,time);
  };
}
