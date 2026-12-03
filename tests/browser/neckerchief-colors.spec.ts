import { test, expect } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { createElement, type CSSProperties } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { NeckerchiefMascot } from '../../src/NeckerchiefMascot';
import { Neckerchief } from '../../src/Neckerchief';

const palettes = [
  ['Rosales (rosa · morado)', '#d75a9e', '#7b3d93'],
  ['Bosque (verde · dorado)', '#14593d', '#edb83c'],
  ['Costa (azul · coral)', '#224a9b', '#e36c51'],
  ['Contraste (blanco · negro)', '#ffffff', '#151617'],
] as const;
const poses = [
  ['wave', 'Saludo'],
  ['horn', 'Trompeta'],
  ['task', 'Liana'],
  ['evaluation', 'Evaluación'],
  ['calendar', 'Calendario'],
  ['scarf', 'Perfil y documento'],
] as const;

test.use({ deviceScaleFactor: 2 });

test('all group mascot poses and the profile scarf show both colors across four palettes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 1120 });
  // Load assets on the same origin. Rendering the actual production components
  // together makes it possible to review identical poses across every palette.
  const css = await readFile('src/project-experience.css', 'utf8');
  const maskRules = css.slice(
    css.indexOf('.neckerchief-mascot {'),
    css.indexOf('.pending-evaluation-leaves {'),
  );
  const markup = palettes
    .map(([name, primary, secondary], index) =>
      renderToStaticMarkup(
        createElement(
          'article',
          {
            style: {
              '--mascot-primary': primary,
              '--mascot-secondary': secondary,
            } as CSSProperties,
          },
          createElement(
            'header',
            null,
            name,
            ...[primary, secondary].map((backgroundColor) =>
              createElement('i', { key: backgroundColor, style: { backgroundColor } }),
            ),
          ),
          ...poses.map(([kind, label]) =>
            createElement(
              'figure',
              { key: kind, 'data-pose': kind },
              createElement(
                'div',
                { className: 'art' },
                kind === 'scarf'
                  ? createElement(Neckerchief, {
                      group: {
                        colorPrimary: primary,
                        colorSecondary: secondary,
                      },
                    })
                  : createElement(NeckerchiefMascot, { kind }),
              ),
              createElement('figcaption', null, label),
            ),
          ),
        ),
        { identifierPrefix: 'palette-' + index + '-' },
      ),
    )
    .join('');
  await page.route('**/_visual-panoletas', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="es"><meta charset="utf-8"><title>Pañoletas Bandarlog</title>
    <style>
      ${maskRules}
      *{box-sizing:border-box} body{margin:0;padding:24px;background:#faf8f2;color:#23372b;font:15px system-ui}
      h1{font-size:26px;margin:0 0 16px}
      article{display:grid;grid-template-columns:repeat(6,1fr);gap:10px;padding:12px 0;border-top:1px solid #dfe5da}
      header{grid-column:1/-1;font-weight:700;display:flex;align-items:center;gap:7px}
      i{display:inline-block;width:16px;height:16px;border:1px solid #68786b;border-radius:4px}
      figure{margin:0;text-align:center;background:#fffefa;padding:8px;border-radius:8px}
      .art{height:146px;display:grid;place-items:center}
      .art .neckerchief-mascot{width:125px}.art .profile-neckerchief{width:57px;height:67px} figcaption{margin-top:5px}
    </style>
    <main><h1>Pañoletas por grupo</h1>${markup}</main></html>`,
    }),
  );
  await page.goto('/_visual-panoletas');
  await page.locator('img').evaluateAll(async (images) => {
    await Promise.all(images.map((image) => (image as HTMLImageElement).decode()));
  });
  await expect(page.locator('figure')).toHaveCount(palettes.length * poses.length);
  for (const [i, [, primary, secondary]] of palettes.entries()) {
    for (const [kind, name] of poses) {
      const screenshot = await page
        .locator('article')
        .nth(i)
        .locator(`[data-pose="${kind}"] .art`)
        .screenshot();
      const { data, info } = await sharp(screenshot)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      for (const color of [primary, secondary]) {
        const rgb = color
          .slice(1)
          .match(/../g)!
          .map((n) => parseInt(n, 16));
        let matches = 0;
        for (let p = 0; p < data.length; p += info.channels)
          if (rgb.every((channel, j) => Math.abs(data[p + j] - channel) <= 4)) matches++;
        // Cream backgrounds are intentionally off-white, including the pure-white case.
        expect(matches, `${palettes[i][0]} · ${name} · ${color}`).toBeGreaterThan(2);
      }
    }
  }
  const captures = process.env.CALENDAR_CAPTURE_DIR;
  if (captures) {
    await mkdir(captures, { recursive: true });
    await page.locator('main').screenshot({ path: captures + '/panoletas-por-grupo.png' });
  }
});
