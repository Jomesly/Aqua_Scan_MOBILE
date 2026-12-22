/**
 * Opening and closing rows without animating height. The layout changes once, then everything below slides from
 * where it was to where it belongs with `transform`, so the work stays on the GPU. Being tapped again halfway is
 * fine: positions are measured as they look on screen, so the next slide starts from there.
 */
const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
const DURATION = 300;
const ID = 'slide';

const reduced = () => typeof window === 'undefined' || !window.matchMedia
  || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Everything that comes after `anchor` inside the page, level by level. */
function below(anchor) {
  const found = [];
  for (let el = anchor; el && el.id !== 'main' && el !== document.body; el = el.parentElement) {
    for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
      // Bars that stick to the screen do not move with the content.
      if (getComputedStyle(next).position !== 'sticky') found.push(next);
    }
  }
  return found;
}

const stop = (el) => el.getAnimations().filter((a) => a.id === ID).forEach((a) => a.cancel());

function play(el, from, delay = 0) {
  const animation = el.animate([from, { opacity: 1, transform: 'none' }], { duration: DURATION, easing: EASE, delay, fill: 'backwards' });
  animation.id = ID;
}

/** Runs `change` (which must update the DOM at once) and slides what is below `anchor`. `reveal` lists the new parts to fade in. */
export function slideBelow(anchor, change, reveal) {
  if (reduced() || !anchor?.animate) { change(); return; }
  const items = below(anchor);
  const before = items.map((el) => el.getBoundingClientRect().top);
  items.forEach(stop);
  change();
  const shifts = items.map((el, i) => before[i] - el.getBoundingClientRect().top);
  items.forEach((el, i) => {
    if (Math.abs(shifts[i]) > 1) play(el, { opacity: 1, transform: `translateY(${shifts[i]}px)` });
  });
  for (const el of reveal?.() || []) {
    stop(el);
    play(el, { opacity: 0, transform: 'translateY(-8px)' }, 40);
  }
}

/** onClick for a <summary>. The browser still owns the open state, keyboard use and what screen readers hear. */
export function toggleDetails(event) {
  const details = event.currentTarget.parentElement;
  event.preventDefault();
  slideBelow(details, () => { details.open = !details.open; },
    () => (details.open ? [...details.children].slice(1) : []));
}
