import type { PickedImage } from '../../plugins/types';

/** Opens the OS file picker for a PNG/JPEG. The webview only receives the bytes, never a path. */
export function pickImageFile(): Promise<PickedImage | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg';
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      const format = file?.type === 'image/png' ? 'png' : file?.type === 'image/jpeg' ? 'jpeg' : null;
      if (!file || !format) return resolve(null);
      void (async () => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const bitmap = await createImageBitmap(file);
        const picked: PickedImage = { dataBase64: toBase64(bytes), format, width: bitmap.width, height: bitmap.height };
        bitmap.close();
        resolve(picked);
      })().catch(() => resolve(null));
    });
    input.click();
  });
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
