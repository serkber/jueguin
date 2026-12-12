// WebGPU bootstrap: adapter -> device -> canvas context + texture loading helpers.
import { reportError } from './errorOverlay';

export interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  canvas: HTMLCanvasElement;
}

export interface TextureInfo {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  texture: GPUTexture;
  view: GPUTextureView;
  normalMap?: TextureInfo;
}

declare global {
  interface Window {
    __jueguinDevice?: GPUDevice;
  }
}

export async function initGpu(canvas: HTMLCanvasElement): Promise<Gpu> {
  if (!navigator.gpu) throw new Error('WebGPU is not supported in this browser.');

  // Reuse existing healthy GPUDevice across Vite HMR reloads so swapchain textures never mismatch devices.
  let device = window.__jueguinDevice;
  if (!device) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU-compatible GPU adapter found.');

    device = await adapter.requestDevice();
    window.__jueguinDevice = device;

    device.addEventListener('uncapturederror', (e) => {
      const msg = (e as GPUUncapturedErrorEvent).error.message;
      console.error('[WebGPU]', msg);
      if (__DEBUG__) reportError('WebGPU Validation', msg);
    });
    device.lost.then((info) => {
      if (window.__jueguinDevice === device) {
        window.__jueguinDevice = undefined;
      }
      if (info.reason !== 'destroyed') {
        const msg = `Device lost (${info.reason}): ${info.message}`;
        console.error('[WebGPU]', msg);
        if (__DEBUG__) reportError('WebGPU Device Lost', msg);
      }
    });
  }

  // Connect HTML canvas to the GPU using the display's preferred color format (typically bgra8unorm).
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('Failed to create WebGPU canvas context.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  return { device, context, format, canvas };
}

/** Matches the canvas backing resolution to its physical display pixels. Returns true if resized. */
export function resizeCanvasToDisplay(canvas: HTMLCanvasElement): boolean {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width === w && canvas.height === h) return false;
  canvas.width = w;
  canvas.height = h;
  return true;
}

/** Fetches an image and uploads its raw pixels into a GPU texture with metadata for the Render Inspector. */
export async function loadTextureInfo(device: GPUDevice, url: string, name?: string): Promise<TextureInfo> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Failed to fetch texture "${url}" (HTTP ${resp.status}).`);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

  const label = name ?? url.split('/').pop() ?? url;
  const texture = device.createTexture({
    label: `texture:${label}`,
    size: [bitmap.width, bitmap.height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [bitmap.width, bitmap.height]);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();

  return {
    id: url,
    name: label,
    url,
    width,
    height,
    texture,
    view: texture.createView({ label: `view:${label}` }),
  };
}

/** Convenience wrapper returning only the GPUTexture (backwards-compatible with Lesson 01). */
export async function loadTexture(device: GPUDevice, url: string): Promise<GPUTexture> {
  const info = await loadTextureInfo(device, url);
  return info.texture;
}
