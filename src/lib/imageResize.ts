/**
 * Foto de celular costuma ter 4 a 12 MB. Antes de enviar, reduz para um tamanho bom para a tela
 * (o cartão do app mostra no máximo ~800 px) e guarda em JPEG: abre rápido no 4G e cabe no limite do servidor.
 */

/** Maior lado da foto enviada, em pixels. */
export const MAX_PHOTO_SIDE = 1400;
/** Maior arquivo aceito para abrir (antes de reduzir). */
export const MAX_INPUT_BYTES = 30 * 1024 * 1024;

/** Reduz mantendo a proporção; nunca aumenta. */
export function fitWithin(
  width: number,
  height: number,
  max = MAX_PHOTO_SIDE,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Lê a foto, reduz e devolve como `data:image/jpeg;base64,…`. */
export function resizeImageFile(file: File, max = MAX_PHOTO_SIDE, quality = 0.86): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Escolha um arquivo de imagem (JPG, PNG ou WebP).'));
      return;
    }
    if (file.size > MAX_INPUT_BYTES) {
      reject(new Error('A foto é grande demais (máximo 30 MB).'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight, max);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx || width === 0) {
        reject(new Error('Não foi possível preparar a foto.'));
        return;
      }
      ctx.fillStyle = '#fff'; // PNG com fundo transparente vira fundo branco no JPEG
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const out = canvas.toDataURL('image/jpeg', quality);
      if (out.length > 6.5 * 1024 * 1024) {
        reject(new Error('A foto ainda ficou muito pesada. Tente uma imagem menor.'));
        return;
      }
      resolve(out);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível abrir a foto. Use JPG, PNG ou WebP.'));
    };
    img.src = url;
  });
}
