import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { TANK, feedingPoint } from '../web/aquarium/scene.js';

test('定点投食跟随转动和缩放后的画面，能命中水面并保持在缸内', () => {
  for (const aspect of [.5, 1.5, 2.35]) for (const angle of [-.52,0,.61]) {
    const camera=new PerspectiveCamera(42,aspect,.01,100);
    const d=Math.max(5.1,4/aspect);
    camera.position.set(d*Math.sin(angle),3,d*Math.cos(angle));
    camera.lookAt(0,1,0);
    camera.updateMatrixWorld();
    for(const x of [-.68,.54]){
      const spot=new Vector3(x,TANK.waterY-.04,.35);
      const p=spot.clone().project(camera);
      const u=(1+p.x)/2;
      assert.ok(feedingPoint(camera,u,(1-p.y)/2).distanceTo(spot)<1e-6);
      assert.ok(Math.abs(feedingPoint(camera,u,.6).project(camera).x-p.x)<1e-6);
    }
    for(const u of [0,1]) for(const v of [0,.5,1]){
      const p=feedingPoint(camera,u,v);
      assert.ok(Math.abs(p.x)<TANK.width/2 && Math.abs(p.z)<TANK.depth/2);
    }
  }
});
