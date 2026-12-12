// 2D pixel-art camera with smooth target follow, middle-mouse free pan, zoom, and integer pixel snapping.

export class Camera2D {
  x = 0; // camera center X in world pixels
  y = 0; // camera center Y in world pixels
  zoom = 3; // logical CSS pixel zoom (multiplied by devicePixelRatio at render time)
  pixelSnap = true;
  followPlayer = true;
  followLerp = 10; // higher = tighter follow

  update(targetX: number, targetY: number, dt: number): void {
    if (!this.followPlayer) return;
    const t = 1 - Math.exp(-this.followLerp * dt);
    this.x += (targetX - this.x) * t;
    this.y += (targetY - this.y) * t;
  }

  /** Pans camera 1:1 with a CSS-pixel mouse drag delta and detaches player auto-follow. */
  panByCssDelta(dxCss: number, dyCss: number): void {
    this.followPlayer = false;
    this.x -= dxCss / this.zoom;
    this.y -= dyCss / this.zoom;
  }

  /**
   * Sets the zoom keeping the world point under the cursor fixed on screen. `dxCss` / `dyCss` are the cursor offset
   * from the canvas center in CSS pixels. While following the player the follow would undo the shift, so the zoom
   * stays centered on the player.
   */
  zoomAt(nextZoom: number, dxCss: number, dyCss: number): void {
    if (!this.followPlayer) {
      this.x += dxCss / this.zoom - dxCss / nextZoom;
      this.y += dyCss / this.zoom - dyCss / nextZoom;
    }
    this.zoom = nextZoom;
  }

  snapImmediate(targetX: number, targetY: number): void {
    this.x = targetX;
    this.y = targetY;
  }
}
