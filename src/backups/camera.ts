// 2D pixel-art camera with smooth target follow, zoom, and optional integer pixel snapping.

export class Camera2D {
  x = 0; // camera center X in world pixels
  y = 0; // camera center Y in world pixels
  zoom = 3; // logical CSS pixel zoom (multiplied by devicePixelRatio at render time)
  pixelSnap = true;
  followLerp = 10; // higher = tighter follow

  update(targetX: number, targetY: number, dt: number): void {
    const t = 1 - Math.exp(-this.followLerp * dt);
    this.x += (targetX - this.x) * t;
    this.y += (targetY - this.y) * t;
  }

  snapImmediate(targetX: number, targetY: number): void {
    this.x = targetX;
    this.y = targetY;
  }
}
