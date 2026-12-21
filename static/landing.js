const hover = matchMedia('(hover: hover)');
const choices = document.querySelectorAll('.choices button');
let active;

function show(button) {
  if (active === button) return;
  if (active) {
    active.setAttribute('aria-expanded', 'false');
    active.nextElementSibling.setAttribute('aria-hidden', 'true');
  }
  active = button;
  if (active) {
    active.setAttribute('aria-expanded', 'true');
    active.nextElementSibling.setAttribute('aria-hidden', 'false');
  }
}

function positionPreview(button, event) {
  const preview = button.nextElementSibling;
  const row = button.getBoundingClientRect();
  const x = event ? event.clientX : innerWidth / 2;
  const y = event ? event.clientY : row.top + row.height / 2;
  const width = preview.offsetWidth;
  const height = preview.offsetHeight;
  const narrow = innerWidth <= 700;
  const left = narrow ? (innerWidth - width) / 2 : Math.min(innerWidth * .4 + x * .16, row.right - width - 50);
  const top = narrow ? (row.top > height + 80 ? row.top - height - 8 : row.bottom + 8) : y - height / 2;
  preview.style.setProperty('--x', left + 'px');
  preview.style.setProperty('--y', Math.max(74, Math.min(top, innerHeight - height - 16)) + 'px');
}

for (const button of choices) {
  function reveal(event) {
    if (!hover.matches || event.pointerType === 'touch') return;
    positionPreview(button, event);
    show(button);
  }
  button.addEventListener('pointerenter', reveal);
  button.addEventListener('pointermove', reveal);
  button.addEventListener('pointerleave', event => {
    if (hover.matches && event.pointerType !== 'touch' && active === button) show(null);
  });
  button.addEventListener('focus', () => {
    if (hover.matches && button.matches(':focus-visible')) {
      positionPreview(button);
      show(button);
    }
  });
  button.addEventListener('blur', () => {
    if (active === button) show(null);
  });
  button.addEventListener('click', event => {
    if (hover.matches && event.pointerType === 'mouse') return;
    if (hover.matches) positionPreview(button);
    show(active === button ? null : button);
  });
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') show(null);
});
hover.addEventListener('change', () => show(null));
new IntersectionObserver(([entry]) => {
  document.querySelector('.following').classList.toggle('in-tour', entry.isIntersecting);
}).observe(document.querySelector('.showcase'));

// Forward mouse input to the non-interactive layer. Ripples.js generates the entire wake.
if (matchMedia('(any-hover: hover) and (any-pointer: fine) and (prefers-reduced-motion: no-preference)').matches) {
  const {default: Ripples} = await import('./vendor/ripples-js-1.3.1/ripples.min.mjs');
  const layer = document.querySelector('.water');
  const [water] = Ripples.init(layer, {
    imageUrl: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#808080"/></svg>'),
    interactive: 'hover', dropRadius: 16, damping: .87, specular: .35, dpr: .5,
  });
  if (water?.supported) {
    document.addEventListener('pointermove', event => {
      if (event.pointerType === 'mouse' && event.target !== layer) {
        layer.dispatchEvent(new PointerEvent('pointermove', {clientX: event.clientX, clientY: event.clientY, pointerType: 'mouse'}));
      }
    }, {passive: true});
    document.documentElement.addEventListener('pointerleave', () => layer.dispatchEvent(new PointerEvent('pointerleave')));
  }
}
