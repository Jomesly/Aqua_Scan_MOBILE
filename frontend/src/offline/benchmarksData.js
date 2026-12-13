/**
 * Static thesis benchmark tables matching backend/tilapiers/benchmarks.py so
 * Evaluation.jsx renders identically in offline Android mode.
 */

export const PAPER_TABLE_10 = Object.freeze({
  models: ['YOLOv8s', 'YOLO11s', 'YOLO26s'],
  rows: [
    ['Precision', [0.897, 0.748, 0.904], 'max'],
    ['Recall', [0.675, 0.612, 0.594], 'max'],
    ['F1-score', [0.770, 0.673, 0.717], 'max'],
    ['mAP50', [0.683, 0.637, 0.641], 'max'],
    ['mAP50-95', [0.470, 0.406, 0.440], 'max'],
    ['AP50, Healthy', [0.995, 0.984, 0.995], 'max'],
    ['AP50, Red sores (trained as Aeromonas)', [0.302, 0.298, 0.260], 'max'],
    ['AP50, Skin erosion (trained as TiLV)', [0.751, 0.631, 0.667], 'max'],
    ['CPU time per image (ms)', [294.7, 265.6, 259.1], 'min'],
    ['Model size (MB)', [22.5, 19.2, 20.3], 'min'],
  ],
  note: 'One training run per model (100 epochs, 640 px, batch 16, seed 0) on Google Colab with an NVIDIA T4, '
    + 'tested on 33 held-out unique photographs.',
});

export const PAPER_TABLE_11 = Object.freeze({
  models: ['YOLOv8s', 'YOLO11s', 'YOLO26s'],
  rows: [
    ['Balanced (0.25 / 0.25 / 0.25 / 0.25)', [0.968, 0.911, 0.955]],
    ['Precision focus (0.40 / 0.20 / 0.20 / 0.20)', [0.973, 0.894, 0.964]],
    ['Recall focus (0.20 / 0.40 / 0.20 / 0.20)', [0.974, 0.910, 0.940]],
    ['mAP50 focus (0.20 / 0.20 / 0.40 / 0.20)', [0.974, 0.915, 0.951]],
    ['CPU speed focus (0.20 / 0.20 / 0.20 / 0.40)', [0.950, 0.924, 0.964]],
  ],
});

export function buildOfflineBenchmarks(screenerInfo) {
  return {
    table10: PAPER_TABLE_10,
    table11: PAPER_TABLE_11,
    curve: null,
    best_epoch: null,
    final_epoch: null,
    images: [],
    deployed: screenerInfo,
  };
}
