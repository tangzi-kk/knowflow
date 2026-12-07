import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'obsidian') {
      return {
        url: 'data:text/javascript,export class Plugin{}export class Notice{}export const Platform={isDesktopApp:false};',
        shortCircuit: true,
      };
    }
    if (specifier.startsWith('./') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const typescriptUrl = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(typescriptUrl)) return nextResolve(typescriptUrl.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { detectImageExtension } = await import('../src/imageRender.ts');

test('detectImageExtension identifies PNG, JPEG, GIF, WebP and SVG magic bytes', () => {
  assert.equal(
    detectImageExtension(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    '.png',
  );
  assert.equal(detectImageExtension(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), '.jpg');
  assert.equal(detectImageExtension(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), '.gif');
  assert.equal(
    detectImageExtension(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    '.webp',
  );
  assert.equal(detectImageExtension(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), '.svg');
  assert.equal(detectImageExtension(new Uint8Array([0x01, 0x02, 0x03])), '.png');
});
