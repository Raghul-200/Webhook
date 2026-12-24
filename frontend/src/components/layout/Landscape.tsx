import { useEffect, useRef } from "react";

function paint(canvas: HTMLCanvasElement) {
  const c = canvas.getContext("2d")!;
  let seed = 17;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  c.setTransform(2, 0, 0, 2, 0, 0);
  const sky = c.createLinearGradient(0, 0, 0, 540);
  sky.addColorStop(0, "#779fa4");
  sky.addColorStop(0.53, "#f5d7ac");
  sky.addColorStop(1, "#f99f6d");
  c.fillStyle = sky;
  c.fillRect(0, 0, 800, 1000);
  c.fillStyle = "#fff2c5";
  c.beginPath();
  c.arc(474, 338, 92, 0, Math.PI * 2);
  c.fill();
  for (let i = 0; i < 7; i++) {
    const x = 220 + random() * 162,
      y = 220 + random() * 90;
    c.strokeStyle = "#374343";
    c.lineWidth = 1.6;
    c.beginPath();
    c.moveTo(x - 9, y - 4);
    c.quadraticCurveTo(x - 2, y - 3, x, y);
    c.quadraticCurveTo(x + 4, y - 6, x + 10, y - 6);
    c.stroke();
  }
  function ridge(
    color: string,
    base: number,
    slope: number,
    height: number,
    trees: number,
  ) {
    c.fillStyle = color;
    const phase = random() * 8;
    let noise = 0;
    for (let x = 0; x < 800; x++) {
      noise = 0.94 * noise + random() * 4 - 2;
      const y =
        base +
        slope * (x - 400) +
        height *
          (Math.sin(x / 99 + phase) +
            0.32 * Math.sin(x / 36) +
            0.1 * Math.cos(x / 11)) +
        noise;
      c.fillRect(x, y, 1, 1000 - y);
      if (trees && random() < Math.min(0.6, 12 / trees)) {
        const h = trees * (0.15 + 0.85 * random());
        c.fillRect(x - h * 0.009, y - h, h * 0.018, h + 10);
        for (let j = 1; j < 34; j++) {
          const width = (h * (random() + 0.5) * j) / 230;
          const top = y - h + (j * h) / 38;
          c.beginPath();
          c.moveTo(x, top - h * 0.09);
          c.lineTo(x - width, top);
          c.lineTo(x + width, top + random() * h * 0.04);
          c.fill();
        }
      }
    }
  }
  ridge("#e99366", 432, -0.08, 34, 0);
  ridge("#c37055", 488, 0.21, 45, 0);
  ridge("#935653", 560, -0.29, 35, 10);
  ridge("#5e4951", 630, 0.36, 42, 26);
  ridge("#35444a", 720, -0.37, 31, 52);
  ridge("#1c3738", 820, 0.36, 38, 100);
  ridge("#102728", 955, -0.33, 48, 260);
  const pixels = c.getImageData(0, 0, 1600, 2000);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const grain = (random() - 0.5) * 23;
    for (let j = 0; j < 3; j++) pixels.data[i + j] += grain;
  }
  c.putImageData(pixels, 0, 0);
}

export default function Landscape() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => paint(ref.current!), []);
  return (
    <aside aria-hidden="true">
      <canvas ref={ref} width="1600" height="2000" />
    </aside>
  );
}
