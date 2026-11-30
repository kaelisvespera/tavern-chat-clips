const MIN_CONTRAST = 4.5;

function luminance(rgb) {
  return rgb.slice(0, 3).reduce((sum, channel, i) => {
    const v = channel / 255;
    return sum + (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i];
  }, 0);
}

export function choosePanelSurface(ink, tint) {
  const l = luminance(ink);
  const contrast = rgb => {
    const b = luminance(rgb);
    return (Math.max(l, b) + 0.05) / (Math.min(l, b) + 0.05);
  };
  // Keep the existing theme tint when it already gives a legible opaque surface.
  if (tint && tint[3] >= 20 && contrast(tint) >= MIN_CONTRAST) return null;

  const white = [255, 255, 255];
  const black = [0, 0, 0];
  const light = contrast(white) >= contrast(black);
  const soft = light ? [248, 247, 244] : [24, 25, 28];
  return contrast(soft) >= MIN_CONTRAST ? soft : light ? white : black;
}

export function createPanelTheme(doc, declarations) {
  let lastInk, lastTint, context;
  function sample(color) {
    if (!color || !doc.defaultView.CSS.supports('color', color)) return null;
    context ??= doc.createElement('canvas').getContext('2d', { willReadFrequently: true });
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }
  return () => {
    const style = doc.defaultView.getComputedStyle(doc.body);
    const ink = style.getPropertyValue('--SmartThemeBodyColor').trim() || style.color;
    const tint = style.getPropertyValue('--SmartThemeBlurTintColor').trim();
    if (ink === lastInk && tint === lastTint) return;
    lastInk = ink;
    lastTint = tint;
    const surface = choosePanelSurface(sample(ink) ?? [245, 246, 255], sample(tint));
    if (surface) declarations.setProperty('--th-panel-auto-surface', 'rgb(' + surface.join(', ') + ')');
    else declarations.removeProperty('--th-panel-auto-surface');
  };
}

