import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { ApiImage } from './ApiMedia';
import { SPRING_PRESS, SPRING_PUSH, TAP, useModal } from './Motion';

const CLOSER = 2.5;

function Viewer({ src, alt, origin, onClose }) {
  const rootRef = useRef(null);
  const doneRef = useRef(null);
  const stageRef = useRef(null);
  const frameRef = useRef(null);
  const [limits, setLimits] = useState(null); // set while zoomed in: how far the photo may be dragged
  useModal(rootRef, onClose, doneRef);

  const toggle = () => {
    if (limits) { setLimits(null); return; }
    const stage = stageRef.current;
    const frame = frameRef.current;
    const room = (size, space) => Math.max(0, (size * CLOSER - space) / 2);
    const x = room(frame.offsetWidth, stage.clientWidth);
    const y = room(frame.offsetHeight, stage.clientHeight);
    setLimits({ left: -x, right: x, top: -y, bottom: y });
  };

  // Grow out of the photo that was tapped, and shrink back into it.
  const small = {
    opacity: 0,
    scale: Math.min(1, origin.width / window.innerWidth) * 0.94,
    y: origin.top + origin.height / 2 - window.innerHeight / 2,
  };
  return (
    <div className="zoom-root" ref={rootRef} role="dialog" aria-modal="true" aria-label={alt}>
      <motion.div className="zoom-scrim" aria-hidden="true" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
        exit={{ opacity: 0, transition: { duration: 0.18 } }} />
      <div className="zoom-stage" ref={stageRef} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <motion.div className="zoom-frame" ref={frameRef} initial={small} animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ ...small, transition: { duration: 0.18, ease: 'easeIn' } }} transition={SPRING_PUSH}>
          <motion.div className={`zoom-pan ${limits ? 'is-close' : ''}`} drag={Boolean(limits)} dragConstraints={limits || false}
            dragElastic={0.12} animate={limits ? { scale: CLOSER } : { scale: 1, x: 0, y: 0 }} transition={SPRING_PUSH} onTap={toggle}>
            <ApiImage src={src} alt={alt} draggable="false" />
          </motion.div>
        </motion.div>
      </div>
      <motion.div className="zoom-bar" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 24, transition: { duration: 0.16 } }} transition={SPRING_PUSH}>
        <motion.button type="button" className="zoom-btn is-icon" whileTap={TAP} transition={SPRING_PRESS} onClick={toggle}
          aria-label={limits ? 'Zoom out' : 'Zoom in'}>
          {limits ? <ZoomOut size={22} aria-hidden="true" /> : <ZoomIn size={22} aria-hidden="true" />}
        </motion.button>
        <motion.button type="button" className="zoom-btn" ref={doneRef} whileTap={TAP} transition={SPRING_PRESS} onClick={onClose}>Done</motion.button>
      </motion.div>
    </div>
  );
}

/** A photo at full screen. `origin` is the on-screen box of the photo that was tapped, or null while closed. */
export function PhotoZoom({ src, alt, origin, onClose }) {
  return createPortal(
    <AnimatePresence>{origin && <Viewer key="zoom" src={src} alt={alt} origin={origin} onClose={onClose} />}</AnimatePresence>,
    document.body,
  );
}
