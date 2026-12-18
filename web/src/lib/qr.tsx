// QR code en pixels (une case = un pixel du canevas, agrandi sans flou par la feuille de style).
import qrcode from 'qrcode-generator';
import { useEffect, useRef } from 'preact/hooks';

export function QrCode({ text, label }: { text: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const margin = 2;
    const c = canvas.current!;
    c.width = n + margin * 2;
    c.height = n + margin * 2;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (qr.isDark(r, col)) ctx.fillRect(col + margin, r + margin, 1, 1);
  }, [text]);
  return <canvas ref={canvas} class="qr" role="img" aria-label={label} data-qr={text} />;
}
