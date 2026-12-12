import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import {
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  Filter,
  KeyRound,
  Layers,
  Minus,
  Orbit,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  X,
  Zap,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  ChapterSummaryNode,
  CovenantHistoryEntry,
  CovenantKnowledgeStatus,
  CovenantLifecycle,
  CovenantParticipantKnowledge,
  CovenantRecord,
  EdgeKind,
  EntityKind,
  EntityNode,
  EventNode,
  GraphEdge,
  ManuscriptTheme,
  ProjectedCovenantState,
  ProjectedGraph,
  RecallSnapshot,
  SimulationSource,
} from '../../types';
import {
  computeStrataZMap,
  createDefaultCamera3D,
  fitCamera3D,
  hitTestLinks3D,
  hitTestNodes3D,
  orbitCamera3D,
  panCamera3D,
  projectPoint3D,
  selectVisibleLabels3D,
  sortNodesBackToFront,
  stepCloudZLayout,
  zoomCamera3D,
  type Camera3D,
  type ChapterStratumInput,
  type ChapterStratumPlane,
  type Graph3DLayoutMode,
  type LabelCandidate3D,
  type Link3DInput,
  type Node3DInput,
  type ProjectedNode3D,
} from './graph3d';
import { COVENANT_KNOWLEDGE_LABELS, ENTITY_KIND_LABELS, TOM_GAP_EDGE_KINDS } from './labels';

export type GraphSelection =
  | { kind: 'entity'; id: string }
  | { kind: 'event'; id: string }
  | { kind: 'edge'; id: string }
  | null;

type GraphViewMode = 'auto' | 'focused' | 'entities' | 'ego' | 'all';
type DimensionMode = '2d' | '3d';

interface ProjectedNode3DRender extends ProjectedNode3D {
  radius: number;
  visualRadius: number;
  simNode: SimNode;
}

interface ProjectedLink3DRender {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  depth: number;
  scale: number;
  depthAlpha: number;
  isParticipation?: boolean;
  simLink: SimLink;
}

interface FocusAnim3D {
  startTime: number;
  duration: number;
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  toZ: number;
}

const AUTO_FOCUS_THRESHOLD = 250;
const FOCUSED_RECENT_FLOORS = 40;
const FOCUSED_TOP_ENTITIES = 60;
const ALL_VIEW_WARN_THRESHOLD = 400;
const LARGE_GRAPH_SIM_THRESHOLD = 120;
const PREWARM_TICKS_PER_FRAME = 7;
const PREWARM_MAX_TICKS = 42;
const ANIMATION_INTERVAL_MS = 66;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

interface SimNode extends SimulationNodeDatum {
  id: string;
  nodeType: 'entity' | 'event';
  label: string;
  sublabel?: string;
  radius: number;
  degree: number;
  locked: boolean;
  entity?: EntityNode;
  event?: EventNode;
  hasOpenLoop: boolean;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string;
  edge?: GraphEdge;
  sourceId: string;
  targetId: string;
  isInvalid: boolean;
  isTomGap: boolean;
  isParticipation?: boolean;
  curveOffset: number;
}

interface CovenantCanvasArc {
  id: string;
  covenantId: string;
  title: string;
  sourceId: string;
  targetId: string;
  status: Exclude<CovenantKnowledgeStatus, 'revoked'>;
  acquiredAtFloor: number;
  isAwaiting: boolean;
  curveOffset: number;
}

interface CanvasPalette {
  bg: string;
  dot: string;
  vignette: string;
  ink: string;
  inkMuted: string;
  surface: string;
  entity: string;
  entityFill: string;
  event: string;
  eventFill: string;
  loop: string;
  tom: string;
  invalid: string;
  xray: string;
  xrayGlow: string;
  covenant: string;
  covenantGlow: string;
  covenantPillBg: string;
  edgeDefault: string;
  selectionRing: string;
}

function getPalette(theme: ManuscriptTheme): CanvasPalette {
  if (theme === 'night_study') {
    return {
      bg: '#1C1814',
      dot: 'rgba(237, 227, 210, 0.085)',
      vignette: 'rgba(10, 8, 6, 0.44)',
      ink: '#EDE3D2',
      inkMuted: '#A89984',
      surface: '#25201A',
      entity: '#6FA3B5',
      entityFill: '#24353B',
      event: '#D97757',
      eventFill: '#3B251E',
      loop: '#E0A94D',
      tom: '#B584B8',
      invalid: 'rgba(168, 153, 132, 0.36)',
      xray: '#F0B94D',
      xrayGlow: 'rgba(240, 185, 77, 0.42)',
      covenant: '#F0B64A',
      covenantGlow: 'rgba(240, 182, 74, 0.34)',
      covenantPillBg: '#2E2518',
      edgeDefault: 'rgba(208, 195, 174, 0.56)',
      selectionRing: '#EDE3D2',
    };
  }
  return {
    bg: '#F5EFE4',
    dot: 'rgba(102, 82, 58, 0.14)',
    vignette: 'rgba(114, 86, 52, 0.11)',
    ink: '#2B2118',
    inkMuted: '#756452',
    surface: '#FBF7F0',
    entity: '#2C5266',
    entityFill: '#EBF1F2',
    event: '#B85D3B',
    eventFill: '#F7EAE3',
    loop: '#C88A2B',
    tom: '#7A4B7B',
    invalid: 'rgba(117, 100, 82, 0.42)',
    xray: '#D49424',
    xrayGlow: 'rgba(212, 148, 36, 0.36)',
    covenant: '#C9821E',
    covenantGlow: 'rgba(214, 146, 36, 0.3)',
    covenantPillBg: '#FBF4E4',
    edgeDefault: 'rgba(65, 49, 35, 0.48)',
    selectionRing: '#2B2118',
  };
}

interface GraphCanvasProps {
  graph: ProjectedGraph | null;
  chapters?: ChapterSummaryNode[];
  projectedCovenants?: ProjectedCovenantState | null;
  theme: ManuscriptTheme;
  maxFloor: number | null;
  selection: GraphSelection;
  onSelect: (sel: GraphSelection) => void;
  lastRecall: RecallSnapshot | null;
  xrayOverlay: boolean;
  onToggleXray: () => void;
  hasExtractPreset: boolean;
  hasChronicleFloors: boolean;
  onGoConfigure: () => void;
  onGoRules?: () => void;
  onExtractLatest: () => void;
  isExtracting: boolean;
}

interface Camera {
  x: number;
  y: number;
  k: number;
}

function quadPoint(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): [number, number] {
  const mt = 1 - t;
  return [
    mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  ];
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function computeControlPoint(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  offset: number,
): [number, number] {
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  return [mx + nx * offset, my + ny * offset];
}

function drawRoundedDiamond(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
): void {
  const corner = r * 0.28;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + corner, y - corner, x + r, y);
  ctx.quadraticCurveTo(x + corner, y + corner, x, y + r);
  ctx.quadraticCurveTo(x - corner, y + corner, x - r, y);
  ctx.quadraticCurveTo(x - corner, y - corner, x, y - r);
  ctx.closePath();
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function render3DCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  time: number,
  pal: CanvasPalette,
  cam3d: Camera3D,
  layout3dMode: Graph3DLayoutMode,
  nodes: SimNode[],
  links: SimLink[],
  zMap: ReadonlyMap<string, number>,
  strataPlanes: ReadonlyArray<ChapterStratumPlane>,
  strataBounds: { minFloor: number; maxFloor: number },
  spot: {
    primaryId: string;
    hop1Nodes: Set<string>;
    hop2Nodes: Set<string>;
    hotEdges: Set<string>;
  } | null,
  sel: GraphSelection,
  hov: { id: string | null; kind: 'node' | 'edge' | null },
  xray: {
    enabled: boolean;
    sets: { seeds: Set<string>; activeNodes: Set<string>; activeEdges: Set<string> };
  },
  covenantLayer: {
    enabled: boolean;
    arcs: CovenantCanvasArc[];
  },
): {
  projectedNodes: ProjectedNode3DRender[];
  projectedLinks: ProjectedLink3DRender[];
  hasVisibleAnimation: boolean;
} {
  const viewport = { width: w, height: h };
  const pulse = 0.5 + 0.5 * Math.sin(time * 0.0024);
  let hasVisibleAnimation = false;

  // 1. Parchment paper base + soft manuscript vignette (no 2D dot-grid)
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const vig = ctx.createRadialGradient(
    w * 0.5,
    h * 0.48,
    Math.min(w, h) * 0.25,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.72,
  );
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, pal.vignette);
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);

  // Compute scene XY center & ring radius for 3D strata / horizon reference
  let sumX = 0;
  let sumY = 0;
  let positionedCount = 0;
  for (const n of nodes) {
    if (n.x !== undefined && n.y !== undefined) {
      sumX += n.x;
      sumY += n.y;
      positionedCount += 1;
    }
  }
  const centerX = positionedCount > 0 ? sumX / positionedCount : 0;
  const centerY = positionedCount > 0 ? sumY / positionedCount : 0;

  let maxR = 140;
  let minNodeZ = Infinity;
  let maxNodeZ = -Infinity;
  for (const n of nodes) {
    if (n.x !== undefined && n.y !== undefined) {
      const d = Math.hypot(n.x - centerX, n.y - centerY);
      if (d > maxR) maxR = d;
    }
    const nz = zMap.get(n.id) ?? 0;
    if (nz < minNodeZ) minNodeZ = nz;
    if (nz > maxNodeZ) maxNodeZ = nz;
  }
  if (!Number.isFinite(minNodeZ)) {
    minNodeZ = 0;
    maxNodeZ = 0;
  }
  const ringR = clamp(maxR + 36, 170, 900);

  const drawRing3D = (
    z: number,
    alpha: number,
    dash: number[],
    lineWidth: number,
  ): {
    rightmost: { sx: number; sy: number; depthAlpha: number } | null;
  } => {
    const segments = 36;
    const pts: Array<{ sx: number; sy: number; visible: boolean; depthAlpha: number }> = [];
    let rightmost: { sx: number; sy: number; depthAlpha: number } | null = null;
    for (let i = 0; i < segments; i += 1) {
      const theta = (i / segments) * Math.PI * 2;
      const px = centerX + Math.cos(theta) * ringR;
      const py = centerY + Math.sin(theta) * ringR;
      const p = projectPoint3D(px, py, z, cam3d, viewport);
      pts.push(p);
      if (
        p.visible &&
        p.sx >= 16 &&
        p.sx <= w - 16 &&
        p.sy >= 24 &&
        p.sy <= h - 24 &&
        (!rightmost || p.sx > rightmost.sx)
      ) {
        rightmost = { sx: p.sx, sy: p.sy, depthAlpha: p.depthAlpha };
      }
    }

    ctx.save();
    ctx.strokeStyle = pal.inkMuted;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let drawing = false;
    for (let i = 0; i <= segments; i += 1) {
      const p = pts[i % segments];
      if (!p.visible) {
        drawing = false;
        continue;
      }
      if (!drawing) {
        ctx.moveTo(p.sx, p.sy);
        drawing = true;
      } else {
        ctx.lineTo(p.sx, p.sy);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    return { rightmost };
  };

  // 2. 3D Spatial Reference / Time Strata Ruler & Chapter Rings
  if (nodes.length > 0) {
    if (layout3dMode === 'strata') {
      type StratumDrawItem = {
        z: number;
        label: string;
        emphasized: boolean;
        depth: number;
        depthAlpha: number;
      };
      const rawItems: Array<{ z: number; label: string; emphasized: boolean }> = [];
      if (strataPlanes.length > 0) {
        for (const ch of strataPlanes) {
          const rangeText =
            ch.floorStart === ch.floorEnd
              ? `#${ch.floorStart}`
              : `#${ch.floorStart}-${ch.floorEnd}`;
          const titlePart = ch.title ? ` ${truncateText(ch.title, 12)}` : '';
          rawItems.push({
            z: ch.z,
            label: `${rangeText}${titlePart}`,
            emphasized: true,
          });
        }
      } else if (maxNodeZ - minNodeZ > 8) {
        const midFloor = Math.round((strataBounds.minFloor + strataBounds.maxFloor) * 0.5);
        rawItems.push(
          { z: minNodeZ, label: `早期 · #${strataBounds.minFloor}`, emphasized: false },
          { z: (minNodeZ + maxNodeZ) * 0.5, label: `中期 · #${midFloor}`, emphasized: false },
          { z: maxNodeZ, label: `近期 · #${strataBounds.maxFloor}`, emphasized: true },
        );
      } else {
        rawItems.push({
          z: minNodeZ,
          label: `时间基准 · #${strataBounds.minFloor}`,
          emphasized: false,
        });
      }

      // Faint vertical time spine connecting earliest to latest plane
      if (rawItems.length >= 2) {
        const firstZ = Math.min(...rawItems.map((it) => it.z));
        const lastZ = Math.max(...rawItems.map((it) => it.z));
        if (lastZ - firstZ > 6) {
          const p0 = projectPoint3D(centerX, centerY, firstZ, cam3d, viewport);
          const p1 = projectPoint3D(centerX, centerY, lastZ, cam3d, viewport);
          if (p0.visible && p1.visible) {
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(p0.sx, p0.sy);
            ctx.lineTo(p1.sx, p1.sy);
            ctx.strokeStyle = pal.inkMuted;
            ctx.globalAlpha = 0.2;
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 5]);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
        }
      }

      const strataItems: StratumDrawItem[] = rawItems.map((it) => {
        const cp = projectPoint3D(centerX, centerY, it.z, cam3d, viewport);
        return {
          ...it,
          depth: cp.depth,
          depthAlpha: cp.depthAlpha,
        };
      });

      const sortedStrata = sortNodesBackToFront(strataItems);
      const placedLabelYs: number[] = [];

      for (const item of sortedStrata) {
        const ringAlpha = clamp(item.depthAlpha * (item.emphasized ? 0.34 : 0.24), 0.09, 0.38);
        const { rightmost } = drawRing3D(item.z, ringAlpha, [4, 5], item.emphasized ? 1.05 : 0.85);
        if (!rightmost) continue;

        const tooClose = placedLabelYs.some((py) => Math.abs(py - rightmost.sy) < 16);
        if (tooClose) continue;
        placedLabelYs.push(rightmost.sy);

        ctx.save();
        ctx.font = `500 10px 'JetBrains Mono', -apple-system, BlinkMacSystemFont, 'PingFang SC', monospace`;
        const tw = ctx.measureText(item.label).width;
        const pillW = tw + 10;
        const pillH = 16;
        const lx = Math.min(w - pillW - 12, rightmost.sx + 8);
        const ly = clamp(rightmost.sy, 22, h - 22);

        // Rim tick dot
        ctx.fillStyle = pal.inkMuted;
        ctx.globalAlpha = clamp(rightmost.depthAlpha * 0.55, 0.2, 0.65);
        ctx.beginPath();
        ctx.arc(rightmost.sx, rightmost.sy, 2.2, 0, Math.PI * 2);
        ctx.fill();

        // Backing pill
        ctx.fillStyle = pal.bg;
        ctx.globalAlpha = clamp(rightmost.depthAlpha * 0.78, 0.35, 0.85);
        ctx.beginPath();
        ctx.roundRect(lx, ly - pillH * 0.5, pillW, pillH, 4);
        ctx.fill();
        ctx.strokeStyle = pal.inkMuted;
        ctx.globalAlpha = clamp(rightmost.depthAlpha * 0.26, 0.12, 0.32);
        ctx.lineWidth = 0.75;
        ctx.stroke();

        ctx.fillStyle = pal.inkMuted;
        ctx.globalAlpha = clamp(rightmost.depthAlpha * 0.88, 0.35, 0.9);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.label, lx + 5, ly + 0.5);
        ctx.restore();
      }
    } else {
      // Cloud mode: subtle equatorial astrolabe ring + 4 cardinal ticks at z = 0
      drawRing3D(0, 0.16, [3, 6], 0.9);
      const tickAngles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
      ctx.save();
      ctx.strokeStyle = pal.inkMuted;
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = 1;
      for (const ang of tickAngles) {
        const inner = projectPoint3D(
          centerX + Math.cos(ang) * (ringR - 10),
          centerY + Math.sin(ang) * (ringR - 10),
          0,
          cam3d,
          viewport,
        );
        const outer = projectPoint3D(
          centerX + Math.cos(ang) * (ringR + 6),
          centerY + Math.sin(ang) * (ringR + 6),
          0,
          cam3d,
          viewport,
        );
        if (inner.visible && outer.visible) {
          ctx.beginPath();
          ctx.moveTo(inner.sx, inner.sy);
          ctx.lineTo(outer.sx, outer.sy);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  // 3. Project all visible nodes & links
  const projectedNodes: ProjectedNode3DRender[] = [];
  const projById = new Map<string, ProjectedNode3DRender>();

  for (const node of nodes) {
    if (node.x === undefined || node.y === undefined) continue;
    const z = zMap.get(node.id) ?? 0;
    const proj = projectPoint3D(node.x, node.y, z, cam3d, viewport);
    const visualRadius = proj.visible ? clamp(node.radius * proj.scale, 3.5, 42) : 0;
    const hitRadiusInput =
      proj.visible && proj.scale > 0 ? visualRadius / proj.scale : node.radius;
    const item: ProjectedNode3DRender = {
      id: node.id,
      sx: proj.sx,
      sy: proj.sy,
      depth: proj.depth,
      scale: proj.scale,
      visible: proj.visible,
      depthAlpha: proj.depthAlpha,
      radius: hitRadiusInput,
      visualRadius,
      simNode: node,
    };
    projectedNodes.push(item);
    projById.set(node.id, item);
  }

  const projectedLinks: ProjectedLink3DRender[] = [];
  for (const link of links) {
    const ps = projById.get(link.sourceId);
    const pt = projById.get(link.targetId);
    if (!ps || !pt || !ps.visible || !pt.visible) continue;
    projectedLinks.push({
      id: link.id,
      x1: ps.sx,
      y1: ps.sy,
      x2: pt.sx,
      y2: pt.sy,
      depth: (ps.depth + pt.depth) * 0.5,
      scale: (ps.scale + pt.scale) * 0.5,
      depthAlpha: (ps.depthAlpha + pt.depthAlpha) * 0.5,
      isParticipation: link.isParticipation,
      simLink: link,
    });
  }

  // 4. Draw Links Back-to-Front
  const sortedLinks = sortNodesBackToFront(projectedLinks);
  for (const pl of sortedLinks) {
    if (
      Math.max(pl.x1, pl.x2) < -60 ||
      Math.min(pl.x1, pl.x2) > w + 60 ||
      Math.max(pl.y1, pl.y2) < -60 ||
      Math.min(pl.y1, pl.y2) > h + 60
    ) {
      continue;
    }

    const link = pl.simLink;
    const depthScale = clamp(pl.scale, 0.35, 1.8);

    if (link.isParticipation) {
      const inSpot = !spot || spot.hotEdges.has(link.id);
      const bothXrayActive =
        xray.enabled &&
        xray.sets.activeNodes.has(link.sourceId) &&
        xray.sets.activeNodes.has(link.targetId);

      if (pl.scale < 0.45 && !(spot && inSpot) && !bothXrayActive) continue;

      let alpha = spot ? (inSpot ? 0.65 : 0.05) : 0.28;
      if (xray.enabled) {
        alpha = bothXrayActive ? Math.max(alpha, 0.42) : Math.min(alpha, 0.07);
      }
      alpha *= pl.depthAlpha;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(pl.x1, pl.y1);
      ctx.lineTo(pl.x2, pl.y2);
      ctx.strokeStyle = pal.inkMuted;
      ctx.setLineDash([2.5, 4]);
      ctx.lineWidth = (spot && inSpot ? 1.2 : 0.9) * depthScale;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      continue;
    }

    const isSelected = sel?.kind === 'edge' && sel.id === link.id;
    const isHovered = hov.kind === 'edge' && hov.id === link.id;
    const isXrayEdge = xray.enabled && xray.sets.activeEdges.has(link.id);
    const inSpot = !spot || spot.hotEdges.has(link.id);

    if (isXrayEdge) {
      hasVisibleAnimation = true;
    }

    let alpha = inSpot ? 0.88 : 0.12;
    if (xray.enabled && !isXrayEdge && !isSelected && !isHovered) {
      alpha = Math.min(alpha, 0.14);
    }
    if (link.isInvalid && !isSelected && !isHovered) {
      alpha *= 0.62;
    }
    alpha *=
      isSelected || isHovered || isXrayEdge ? Math.max(pl.depthAlpha, 0.72) : pl.depthAlpha;

    ctx.save();
    ctx.globalAlpha = alpha;

    if (isXrayEdge) {
      ctx.beginPath();
      ctx.moveTo(pl.x1, pl.y1);
      ctx.lineTo(pl.x2, pl.y2);
      ctx.strokeStyle = pal.xrayGlow;
      ctx.lineWidth = (6.5 + pulse * 2.2) * depthScale;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(pl.x1, pl.y1);
    ctx.lineTo(pl.x2, pl.y2);

    if (isXrayEdge) {
      ctx.strokeStyle = pal.xray;
      ctx.lineWidth = 2.2 * depthScale;
    } else if (link.isInvalid) {
      ctx.strokeStyle = pal.invalid;
      ctx.setLineDash([4, 5]);
      ctx.lineWidth = 1.2 * depthScale;
    } else if (link.isTomGap) {
      ctx.strokeStyle = pal.tom;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = (isSelected || isHovered ? 2.3 : 1.65) * depthScale;
    } else if (link.edge?.kind === 'CONTRADICTS') {
      ctx.strokeStyle = pal.event;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = (isSelected || isHovered ? 2.3 : 1.55) * depthScale;
    } else {
      ctx.strokeStyle = isSelected || isHovered ? pal.ink : pal.edgeDefault;
      ctx.lineWidth = (isSelected || isHovered ? 2.2 : 1.35) * depthScale;
    }

    ctx.stroke();
    ctx.setLineDash([]);

    // Nib-pen arrowhead pulled back to target node rim
    const ps = projById.get(link.sourceId);
    const pt = projById.get(link.targetId);
    const segDx = pl.x2 - pl.x1;
    const segDy = pl.y2 - pl.y1;
    const segLen = Math.hypot(segDx, segDy);
    const srcR = ps?.visualRadius ?? 0;
    const dstR = pt?.visualRadius ?? 0;
    if (segLen > srcR + dstR + 10) {
      const ux = segDx / segLen;
      const uy = segDy / segLen;
      const ax = pl.x2 - ux * (dstR + 3);
      const ay = pl.y2 - uy * (dstR + 3);
      const angle = Math.atan2(segDy, segDx);
      const arrowLen = clamp((isSelected || isXrayEdge ? 8.2 : 6.6) * depthScale, 4, 11);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(
        ax - arrowLen * Math.cos(angle - Math.PI / 6.5),
        ay - arrowLen * Math.sin(angle - Math.PI / 6.5),
      );
      ctx.lineTo(
        ax - arrowLen * Math.cos(angle + Math.PI / 6.5),
        ay - arrowLen * Math.sin(angle + Math.PI / 6.5),
      );
      ctx.closePath();
      ctx.fillStyle = isXrayEdge
        ? pal.xray
        : link.isInvalid
          ? pal.invalid
          : link.isTomGap
            ? pal.tom
            : pal.edgeDefault;
      ctx.fill();
    }

    // Edge semantic label for focused / xray edges
    if ((isSelected || isHovered || isXrayEdge) && link.edge?.label) {
      const lx = (pl.x1 + pl.x2) * 0.5;
      const ly = (pl.y1 + pl.y2) * 0.5;
      const labelText = truncateText(link.edge.label, 18);
      ctx.font = `500 10.5px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif`;
      const tw = ctx.measureText(labelText).width;
      const px = 5;
      const ph = 16;
      ctx.fillStyle = pal.surface;
      ctx.globalAlpha = Math.min(0.95, alpha + 0.14);
      ctx.beginPath();
      ctx.roundRect(lx - tw * 0.5 - px, ly - ph * 0.5, tw + px * 2, ph, 4);
      ctx.fill();
      ctx.strokeStyle = isXrayEdge
        ? pal.xray
        : link.isTomGap
          ? pal.tom
          : pal.invalid;
      ctx.lineWidth = 0.8;
      ctx.stroke();

      ctx.fillStyle = isXrayEdge ? pal.ink : link.isTomGap ? pal.tom : pal.inkMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, lx, ly + 0.5);
    }

    ctx.restore();
  }

  // 4b. Draw Covenant & Cognitive Overlay Arcs in 3D when toggled
  if (covenantLayer.enabled && covenantLayer.arcs.length > 0) {
    for (const arc of covenantLayer.arcs) {
      const ps = projById.get(arc.sourceId);
      const pt = projById.get(arc.targetId);
      if (!ps || !pt || !ps.visible || !pt.visible || arc.sourceId === arc.targetId) continue;
      if (arc.isAwaiting) hasVisibleAnimation = true;
      const depthScale = clamp((ps.scale + pt.scale) * 0.5, 0.4, 1.7);
      const [cx, cy] = computeControlPoint(ps.sx, ps.sy, pt.sx, pt.sy, arc.curveOffset * depthScale);
      ctx.save();
      ctx.globalAlpha = clamp(Math.max(ps.depthAlpha, pt.depthAlpha), 0.55, 0.96);
      ctx.beginPath();
      ctx.moveTo(ps.sx, ps.sy);
      ctx.quadraticCurveTo(cx, cy, pt.sx, pt.sy);
      ctx.strokeStyle = pal.covenantGlow;
      ctx.lineWidth = (5.5 + (arc.isAwaiting ? pulse * 2.2 : 0)) * depthScale;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(ps.sx, ps.sy);
      ctx.quadraticCurveTo(cx, cy, pt.sx, pt.sy);
      ctx.strokeStyle = pal.covenant;
      if (arc.status === 'learned') {
        ctx.setLineDash([10, 5]);
        ctx.lineWidth = 2.0 * depthScale;
      } else if (arc.status === 'suspected' || arc.status === 'misunderstood') {
        ctx.setLineDash([2.5, 4.5]);
        ctx.lineWidth = 1.85 * depthScale;
      } else {
        ctx.lineWidth = 2.3 * depthScale;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  // 5. Draw Nodes Back-to-Front
  const sortedNodes = sortNodesBackToFront(projectedNodes);
  const labelCandidates: LabelCandidate3D[] = [];
  const labelMetaById = new Map<
    string,
    { caption: string; font: string; alpha: number; sx: number; sy: number; tw: number; accent: boolean }
  >();

  for (const pn of sortedNodes) {
    if (!pn.visible) continue;
    const r = pn.visualRadius;
    if (
      pn.sx + r + 32 < 0 ||
      pn.sx - r - 32 > w ||
      pn.sy + r + 32 < 0 ||
      pn.sy - r - 32 > h
    ) {
      continue;
    }

    const node = pn.simNode;
    const isSelected = sel !== null && sel.kind !== 'edge' && sel.id === node.id;
    const isHovered = hov.kind === 'node' && hov.id === node.id;
    const isXraySeed = xray.enabled && xray.sets.seeds.has(node.id);
    const isXrayActive = xray.enabled && xray.sets.activeNodes.has(node.id);

    if (node.hasOpenLoop || isXraySeed || isXrayActive) {
      hasVisibleAnimation = true;
    }

    let alpha = 1;
    if (spot) {
      if (spot.hop1Nodes.has(node.id)) {
        alpha = 1;
      } else if (spot.hop2Nodes.has(node.id)) {
        alpha = 0.55;
      } else {
        alpha = 0.14;
      }
    }
    if (xray.enabled && !isXrayActive && !isXraySeed && !isSelected && !isHovered) {
      alpha = Math.min(alpha, 0.2);
    }
    const depthFade =
      isSelected || isHovered || isXraySeed ? Math.max(pn.depthAlpha, 0.78) : pn.depthAlpha;
    alpha *= depthFade;

    const strokeScale = clamp(pn.scale, 0.5, 1.5);

    ctx.save();
    ctx.globalAlpha = alpha;

    // X-Ray warm gold halo
    if (isXraySeed || isXrayActive) {
      const glowR = r + (isXraySeed ? 10 + pulse * 4 : 6.5 + pulse * 2.5) * strokeScale;
      const grad = ctx.createRadialGradient(pn.sx, pn.sy, r * 0.4, pn.sx, pn.sy, glowR);
      grad.addColorStop(0, pal.xrayGlow);
      grad.addColorStop(1, 'rgba(212, 148, 36, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pn.sx, pn.sy, glowR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Open-loop breathing amber dashed halo
    if (node.hasOpenLoop) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pn.sx, pn.sy, r + (5.5 + pulse * 2.8) * strokeScale, 0, Math.PI * 2);
      ctx.strokeStyle = pal.loop;
      ctx.globalAlpha = alpha * (0.45 + pulse * 0.45);
      ctx.lineWidth = clamp(1.7 * strokeScale, 1, 2.4);
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.restore();
    }

    if (node.nodeType === 'entity') {
      ctx.beginPath();
      ctx.arc(pn.sx, pn.sy, r, 0, Math.PI * 2);
      ctx.fillStyle = pal.entityFill;
      ctx.fill();
      ctx.lineWidth = clamp((isSelected || isHovered ? 2.5 : 1.8) * strokeScale, 1, 3.2);
      ctx.strokeStyle = isXraySeed ? pal.xray : pal.entity;
      ctx.stroke();

      if (r >= 8) {
        ctx.beginPath();
        ctx.arc(pn.sx, pn.sy, Math.max(3, r - clamp(3.4 * strokeScale, 2, 4.5)), 0, Math.PI * 2);
        ctx.lineWidth = 0.8;
        ctx.strokeStyle = pal.entity;
        ctx.globalAlpha = alpha * 0.48;
        ctx.stroke();
        ctx.globalAlpha = alpha;
      }

      if (r >= 9.5) {
        const glyph = node.label.slice(0, 1).toUpperCase();
        ctx.font = `700 ${Math.round(r * 0.66)}px 'Noto Serif SC', Georgia, serif`;
        ctx.fillStyle = pal.entity;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(glyph, pn.sx, pn.sy + 0.5);
      }
    } else {
      drawRoundedDiamond(ctx, pn.sx, pn.sy, r);
      ctx.fillStyle = pal.eventFill;
      ctx.fill();

      const mod = node.event?.modality ?? 'FACT';
      if (mod === 'BELIEF') {
        ctx.setLineDash([2.5, 2.5]);
      } else if (mod === 'PLAN') {
        ctx.setLineDash([5, 3]);
      }
      ctx.lineWidth = clamp(
        (isSelected || isHovered ? 2.4 : mod === 'FACT' ? 1.9 : 1.45) * strokeScale,
        1,
        3,
      );
      ctx.strokeStyle = isXraySeed ? pal.xray : pal.event;
      ctx.stroke();
      ctx.setLineDash([]);

      if (mod === 'FACT' && r >= 9) {
        drawRoundedDiamond(ctx, pn.sx, pn.sy, Math.max(3.5, r - clamp(3.2 * strokeScale, 2, 4.2)));
        ctx.lineWidth = 0.75;
        ctx.globalAlpha = alpha * 0.42;
        ctx.strokeStyle = pal.event;
        ctx.stroke();
        ctx.globalAlpha = alpha;
      }

      if (r >= 11.5) {
        const fontPx = Math.round(clamp(r * 0.54, 7.5, 11));
        ctx.font = `600 ${fontPx}px 'JetBrains Mono', monospace`;
        ctx.fillStyle = pal.event;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(node.sublabel ?? '', pn.sx, pn.sy + 0.5);
      }
    }

    // Selection ring
    if (isSelected) {
      ctx.beginPath();
      ctx.arc(pn.sx, pn.sy, r + clamp(4.5 * strokeScale, 2.5, 7), 0, Math.PI * 2);
      ctx.strokeStyle = pal.selectionRing;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Locked gold wax-seal dot
    if (node.locked && r >= 6) {
      const lx = pn.sx + r * 0.72;
      const ly = pn.sy - r * 0.72;
      ctx.beginPath();
      ctx.arc(lx, ly, clamp(4.6 * strokeScale, 2.2, 6), 0, Math.PI * 2);
      ctx.fillStyle = pal.loop;
      ctx.fill();
      ctx.strokeStyle = pal.surface;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    ctx.restore();

    // Collect 3D label candidates for screen-space AABB collision culling
    const alwaysShow = isSelected || isHovered || isXraySeed;
    if (alwaysShow || (alpha >= 0.24 && r >= 5.5)) {
      const caption = truncateText(node.label, node.nodeType === 'entity' ? 14 : 16);
      const font =
        node.nodeType === 'entity'
          ? `600 11.5px 'Noto Serif SC', 'Songti SC', serif`
          : `500 10.5px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif`;
      ctx.font = font;
      const tw = ctx.measureText(caption).width;
      const ly = pn.sy + r + 10;
      const basePriority =
        node.nodeType === 'entity'
          ? 40 + Math.min(node.degree * 4, 40)
          : 20 + (node.event?.salience ?? 0.5) * 20 + (node.hasOpenLoop ? 15 : 0);
      const priority =
        basePriority +
        (isXrayActive ? 30 : 0) +
        (spot && spot.hop1Nodes.has(node.id) ? 25 : 0);

      labelCandidates.push({
        id: node.id,
        sx: pn.sx,
        sy: ly,
        width: tw + 10,
        height: 17,
        depth: pn.depth,
        priority,
        alwaysShow,
      });
      labelMetaById.set(node.id, {
        caption,
        font,
        alpha,
        sx: pn.sx,
        sy: ly,
        tw,
        accent: isSelected || isHovered || isXraySeed,
      });
    }
  }

  // 6. Draw AABB-culled Chinese node labels back-to-front
  const visibleLabelIds = selectVisibleLabels3D(labelCandidates, 44);
  for (const pn of sortedNodes) {
    if (!visibleLabelIds.has(pn.id)) continue;
    const meta = labelMetaById.get(pn.id);
    if (!meta) continue;

    ctx.save();
    ctx.font = meta.font;
    ctx.fillStyle = pal.bg;
    ctx.globalAlpha = clamp(meta.alpha * 0.86, 0.35, 0.92);
    ctx.beginPath();
    ctx.roundRect(meta.sx - meta.tw * 0.5 - 4.5, meta.sy - 7.5, meta.tw + 9, 15, 4);
    ctx.fill();

    if (meta.accent) {
      ctx.strokeStyle = pal.selectionRing;
      ctx.globalAlpha = clamp(meta.alpha * 0.42, 0.2, 0.55);
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    ctx.globalAlpha = clamp(meta.alpha, 0.32, 1);
    ctx.fillStyle = pal.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(meta.caption, meta.sx, meta.sy + 0.5);
    ctx.restore();
  }

  return { projectedNodes: sortedNodes, projectedLinks: sortedLinks, hasVisibleAnimation };
}

function assignDeterministicRingPositions(
  nodes: SimNode[],
  posCache: Map<string, { x: number; y: number; fx?: number | null; fy?: number | null }>,
): void {
  const uncachedEntities: SimNode[] = [];
  const uncachedEvents: SimNode[] = [];

  for (const n of nodes) {
    if (posCache.has(n.id)) continue;
    if (n.nodeType === 'entity') {
      uncachedEntities.push(n);
    } else {
      uncachedEvents.push(n);
    }
  }

  if (uncachedEntities.length === 0 && uncachedEvents.length === 0) return;

  uncachedEntities.sort(
    (a, b) =>
      (a.entity?.firstFloor ?? 0) - (b.entity?.firstFloor ?? 0) || a.id.localeCompare(b.id),
  );
  uncachedEvents.sort(
    (a, b) => (a.event?.floorId ?? 0) - (b.event?.floorId ?? 0) || a.id.localeCompare(b.id),
  );

  for (let i = 0; i < uncachedEntities.length; i += 1) {
    const n = uncachedEntities[i];
    const r = 68 + Math.sqrt(i + 1) * 34;
    const angle = i * GOLDEN_ANGLE;
    n.x = Math.cos(angle) * r;
    n.y = Math.sin(angle) * r;
  }

  const eventBaseR = Math.max(170, 92 + Math.sqrt(uncachedEntities.length + 1) * 34);
  for (let i = 0; i < uncachedEvents.length; i += 1) {
    const n = uncachedEvents[i];
    const r = eventBaseR + Math.sqrt(i + 1) * 36;
    const angle = i * GOLDEN_ANGLE + (n.event?.floorId ?? 0) * 0.13;
    n.x = Math.cos(angle) * r;
    n.y = Math.sin(angle) * r;
  }
}

interface CovenantBranchSliceContext {
  activeSwipeMap: Map<number, number>;
  activeHashMap: Map<number, string>;
  knowsByEventId: Map<string, GraphEdge[]>;
  contradictionsByEventId: Map<string, Array<{ atFloor: number; invalidAtFloor?: number }>>;
}

interface ResolvedCovenantParticipant {
  entityId: string;
  status: Exclude<CovenantKnowledgeStatus, 'revoked'>;
  acquiredAtFloor: number;
}

interface ResolvedCovenantTimeSlice {
  participants: ResolvedCovenantParticipant[];
  isAwaiting: boolean;
}

function matchesCovenantBranchPath(
  path: readonly SimulationSource[] | undefined,
  activeSwipeMap: ReadonlyMap<number, number>,
  activeHashMap: ReadonlyMap<number, string>,
): boolean {
  if (!path) return true;
  return path.every(({ floorId, swipeId, proseHash }) => {
    const activeHash = activeHashMap.get(floorId);
    return (
      activeSwipeMap.get(floorId) === swipeId &&
      (!proseHash || activeHash === undefined || activeHash === proseHash)
    );
  });
}

function getCovenantOpFloor(
  sourcePath: readonly SimulationSource[] | undefined,
  fallbackFloor: number,
): number {
  if (!sourcePath || sourcePath.length === 0) return fallbackFloor;
  let maxF = -1;
  for (const source of sourcePath) {
    if (source.floorId > maxF) maxF = source.floorId;
  }
  return maxF;
}

function getHistoryTargetEntityId(entry: CovenantHistoryEntry): string | undefined {
  return entry.responderId?.trim() || entry.actorId?.trim() || undefined;
}

function buildCovenantBranchSliceContext(
  projectedCovenants: ProjectedCovenantState,
  graph: ProjectedGraph,
): CovenantBranchSliceContext {
  const activeSwipeMap = new Map<number, number>();
  const activeHashMap = new Map<number, string>();
  for (const source of projectedCovenants.activeFloorSwipes ?? []) {
    activeSwipeMap.set(source.floorId, source.swipeId);
    const hash = source.proseHash ?? graph.floorProseHashes?.get(source.floorId);
    if (hash !== undefined) activeHashMap.set(source.floorId, hash);
  }

  const relevantSourceEventIds = new Set<string>();
  for (const cov of projectedCovenants.covenants.values()) {
    for (const evId of cov.sourceEventIds) {
      relevantSourceEventIds.add(evId);
    }
  }

  const knowsByEventId = new Map<string, GraphEdge[]>();
  const contradictionsByEventId = new Map<
    string,
    Array<{ atFloor: number; invalidAtFloor?: number }>
  >();

  if (relevantSourceEventIds.size > 0) {
    for (const edge of graph.edges.values()) {
      if (edge.kind === 'KNOWS' && relevantSourceEventIds.has(edge.toId)) {
        const list = knowsByEventId.get(edge.toId);
        if (list) list.push(edge);
        else knowsByEventId.set(edge.toId, [edge]);
      } else if (edge.kind === 'CONTRADICTS') {
        const from = graph.events.get(edge.fromId);
        const to = graph.events.get(edge.toId);
        if (
          from?.modality === 'FACT' &&
          to &&
          from.floorId >= to.floorId &&
          relevantSourceEventIds.has(to.id)
        ) {
          const item = {
            atFloor: Math.max(edge.validFromFloor, from.floorId),
            invalidAtFloor: edge.invalidAtFloor,
          };
          const list = contradictionsByEventId.get(to.id);
          if (list) list.push(item);
          else contradictionsByEventId.set(to.id, [item]);
        }
        if (
          to?.modality === 'FACT' &&
          from &&
          to.floorId > from.floorId &&
          relevantSourceEventIds.has(from.id)
        ) {
          const item = {
            atFloor: Math.max(edge.validFromFloor, to.floorId),
            invalidAtFloor: edge.invalidAtFloor,
          };
          const list = contradictionsByEventId.get(from.id);
          if (list) list.push(item);
          else contradictionsByEventId.set(from.id, [item]);
        }
      }
    }
  }

  return { activeSwipeMap, activeHashMap, knowsByEventId, contradictionsByEventId };
}

function isCovenantActiveAtFloor(
  cov: CovenantRecord,
  graph: ProjectedGraph,
  projectedCovenants: ProjectedCovenantState,
  maxFloor: number | null,
  ctx: CovenantBranchSliceContext | null,
): { active: boolean; creationFloor: number; creationRecord?: CovenantRecord } {
  if (cov.vetoed) return { active: false, creationFloor: 0 };
  if (maxFloor === null) {
    return {
      active: cov.lifecycle !== 'retired' && cov.lifecycle !== 'broken',
      creationFloor: cov.source?.floorId ?? 0,
    };
  }

  const overrides = projectedCovenants.manualOverrides;
  const activeSwipeMap = ctx?.activeSwipeMap ?? new Map<number, number>();
  const activeHashMap = ctx?.activeHashMap ?? new Map<number, string>();
  const matches = (path?: readonly SimulationSource[]) =>
    matchesCovenantBranchPath(path, activeSwipeMap, activeHashMap);

  const creationRecord = (overrides?.creations ?? [])
    .filter((c) => c.id === cov.id && matches(c.sourcePath) && (!c.source || matches([c.source])))
    .sort((a, b) => a.createdAt - b.createdAt)
    .at(-1);

  const sourceEventFloors = cov.sourceEventIds
    .map((evId) => graph.events.get(evId)?.floorId)
    .filter((f): f is number => f !== undefined);
  const nonRevokedParticipantFloors = cov.participants
    .filter((p) => p.status !== 'revoked')
    .map((p) => p.acquiredAtFloor);
  const historyFloors = cov.history.map((h) => h.floorId);

  const creationFloor =
    cov.source?.floorId ??
    creationRecord?.source?.floorId ??
    (sourceEventFloors.length > 0
      ? Math.min(...sourceEventFloors)
      : nonRevokedParticipantFloors.length > 0
        ? Math.min(...nonRevokedParticipantFloors)
        : historyFloors.length > 0
          ? Math.min(...historyFloors)
          : 0);

  if (creationFloor > maxFloor) {
    return { active: false, creationFloor, creationRecord };
  }

  const lifecycleOps: Array<{ floorId: number; createdAt: number; lifecycle: CovenantLifecycle }> =
    [];
  for (const op of overrides?.patches ?? []) {
    if (op.id !== cov.id || !op.patch.lifecycle || !matches(op.sourcePath)) continue;
    lifecycleOps.push({
      floorId: getCovenantOpFloor(op.sourcePath, -1),
      createdAt: op.createdAt,
      lifecycle: op.patch.lifecycle,
    });
  }

  let lockedAtOrBeforeMax = false;
  const lockOps = (overrides?.locks ?? [])
    .filter((op) => op.id === cov.id && matches(op.sourcePath))
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const op of lockOps) {
    const opFloor = getCovenantOpFloor(op.sourcePath, -1);
    if (opFloor <= maxFloor) {
      lockedAtOrBeforeMax = op.locked;
    }
    if (op.locked && op.snapshot && matches(op.snapshot.sourcePath)) {
      lifecycleOps.push({
        floorId: opFloor,
        createdAt: op.createdAt,
        lifecycle: op.snapshot.lifecycle,
      });
    }
  }
  lifecycleOps.sort((a, b) => a.floorId - b.floorId || a.createdAt - b.createdAt);

  let manualLifecycleAtMax: CovenantLifecycle | undefined;
  let hasLaterInactiveManualOp = false;
  for (const op of lifecycleOps) {
    if (op.floorId <= maxFloor) {
      manualLifecycleAtMax = op.lifecycle;
    } else if (op.lifecycle === 'retired' || op.lifecycle === 'broken') {
      hasLaterInactiveManualOp = true;
    }
  }

  if (manualLifecycleAtMax === 'retired' || manualLifecycleAtMax === 'broken') {
    return { active: false, creationFloor, creationRecord };
  }

  let brokenAtMax = false;
  let brokenAfterMax = false;
  if (!lockedAtOrBeforeMax) {
    for (const edgeId of cov.requiredStateEdgeIds ?? []) {
      const edge = graph.edges.get(edgeId);
      if (!edge || edge.kind !== 'STATE') {
        brokenAtMax = true;
      } else if (edge.invalidAtFloor !== undefined) {
        if (edge.invalidAtFloor <= maxFloor) brokenAtMax = true;
        else brokenAfterMax = true;
      }
    }
    for (const evId of cov.sourceEventIds) {
      for (const item of ctx?.contradictionsByEventId.get(evId) ?? []) {
        if (
          item.atFloor <= maxFloor &&
          (item.invalidAtFloor === undefined || item.invalidAtFloor > maxFloor)
        ) {
          brokenAtMax = true;
        } else if (item.atFloor > maxFloor && item.invalidAtFloor === undefined) {
          brokenAfterMax = true;
        }
      }
    }
  }

  if (brokenAtMax) {
    return { active: false, creationFloor, creationRecord };
  }

  if (cov.lifecycle === 'retired' || cov.lifecycle === 'broken') {
    const explainedAfterMax =
      hasLaterInactiveManualOp || (cov.lifecycle === 'broken' && brokenAfterMax);
    if (!explainedAfterMax) {
      return { active: false, creationFloor, creationRecord };
    }
  }

  return { active: true, creationFloor, creationRecord };
}

function resolveCovenantTimeSlice(
  cov: CovenantRecord,
  graph: ProjectedGraph,
  projectedCovenants: ProjectedCovenantState,
  maxFloor: number | null,
  ctx: CovenantBranchSliceContext | null,
): ResolvedCovenantTimeSlice | null {
  const { active, creationFloor, creationRecord } = isCovenantActiveAtFloor(
    cov,
    graph,
    projectedCovenants,
    maxFloor,
    ctx,
  );
  if (!active) return null;

  if (maxFloor === null) {
    const participants: ResolvedCovenantParticipant[] = [];
    for (const p of cov.participants) {
      if (p.status === 'revoked' || !graph.entities.has(p.entityId)) continue;
      participants.push({
        entityId: p.entityId,
        status: p.status,
        acquiredAtFloor: p.acquiredAtFloor,
      });
    }
    return {
      participants,
      isAwaiting: Boolean(cov.pendingOffer && cov.lifecycle === 'awaiting_response'),
    };
  }

  const overrides = projectedCovenants.manualOverrides;
  const activeSwipeMap = ctx?.activeSwipeMap ?? new Map<number, number>();
  const activeHashMap = ctx?.activeHashMap ?? new Map<number, string>();
  const matches = (path?: readonly SimulationSource[]) =>
    matchesCovenantBranchPath(path, activeSwipeMap, activeHashMap);

  const manualPartUpdates = (overrides?.participantUpdates ?? []).filter(
    (op) =>
      op.covenantId === cov.id && matches(op.sourcePath) && matches(op.participant.sourcePath),
  );
  const activeLockSnapshots = (overrides?.locks ?? []).filter(
    (op) =>
      op.id === cov.id &&
      op.locked &&
      op.snapshot &&
      matches(op.sourcePath) &&
      matches(op.snapshot.sourcePath),
  );

  const currentByEntity = new Map<string, CovenantParticipantKnowledge>();
  const candidateIds: string[] = [];
  const seenCandidates = new Set<string>();
  const addCandidate = (id?: string) => {
    const trimmed = id?.trim();
    if (!trimmed || seenCandidates.has(trimmed)) return;
    seenCandidates.add(trimmed);
    candidateIds.push(trimmed);
  };
  for (const p of cov.participants) {
    currentByEntity.set(p.entityId, p);
    addCandidate(p.entityId);
  }
  if (creationRecord) {
    for (const p of creationRecord.participants) addCandidate(p.entityId);
  }
  for (const entry of cov.history) {
    if (entry.outcome === 'initiated') {
      addCandidate(entry.actorId);
    } else if (
      entry.outcome === 'learned' ||
      entry.outcome === 'revoked' ||
      entry.outcome === 'answered' ||
      entry.outcome === 'intercepted'
    ) {
      addCandidate(getHistoryTargetEntityId(entry));
    }
  }
  for (const op of manualPartUpdates) addCandidate(op.participant.entityId);

  const sourceEventParticipantIds = new Set<string>();
  for (const evId of cov.sourceEventIds) {
    const ev = graph.events.get(evId);
    if (!ev || ev.floorId > maxFloor) continue;
    for (const id of ev.actorIds) sourceEventParticipantIds.add(id);
    for (const id of ev.targetIds) sourceEventParticipantIds.add(id);
  }

  const participants: ResolvedCovenantParticipant[] = [];

  for (const entityId of candidateIds) {
    const entity = graph.entities.get(entityId);
    if (!entity || entity.firstFloor > maxFloor) continue;

    const curP = currentByEntity.get(entityId);
    const hasLaterHistoryWithinMax =
      curP !== undefined &&
      cov.history.some((entry) => {
        if (entry.floorId <= curP.acquiredAtFloor || entry.floorId > maxFloor) return false;
        if (entry.outcome !== 'learned' && entry.outcome !== 'revoked') return false;
        return getHistoryTargetEntityId(entry) === entityId;
      });

    if (curP && curP.acquiredAtFloor <= maxFloor && !hasLaterHistoryWithinMax) {
      if (curP.status !== 'revoked') {
        participants.push({
          entityId,
          status: curP.status,
          acquiredAtFloor: curP.acquiredAtFloor,
        });
      }
      continue;
    }

    let knowledgeState: { status: CovenantKnowledgeStatus; acquiredAtFloor: number } | null = null;

    let earliestRevokeFloor =
      curP && curP.status === 'revoked' ? curP.acquiredAtFloor : Infinity;
    let earliestNonOriginatorAcq = Infinity;
    for (const entry of cov.history) {
      const targetId = getHistoryTargetEntityId(entry);
      if (targetId !== entityId) continue;
      if (entry.outcome === 'revoked' && entry.floorId < earliestRevokeFloor) {
        earliestRevokeFloor = entry.floorId;
      }
      if (
        (entry.outcome === 'learned' || entry.outcome === 'intercepted') &&
        entry.floorId < earliestNonOriginatorAcq
      ) {
        earliestNonOriginatorAcq = entry.floorId;
      }
    }
    for (const evId of cov.sourceEventIds) {
      for (const edge of ctx?.knowsByEventId.get(evId) ?? []) {
        if (edge.fromId !== entityId) continue;
        const knowsFloor = Math.max(edge.validFromFloor, edge.sourceFloor);
        if (knowsFloor < earliestNonOriginatorAcq) {
          earliestNonOriginatorAcq = knowsFloor;
        }
      }
    }
    let hasManualUpdateAfterMax = false;
    for (const op of manualPartUpdates) {
      if (op.participant.entityId !== entityId) continue;
      if (op.participant.acquiredAtFloor > maxFloor) {
        hasManualUpdateAfterMax = true;
      }
      if (
        op.participant.status !== 'revoked' &&
        op.participant.acquiredAtFloor < earliestNonOriginatorAcq
      ) {
        earliestNonOriginatorAcq = op.participant.acquiredAtFloor;
      }
    }

    // 1. Creation baseline (explicit creation snapshot, or originator overwritten later)
    if (creationRecord) {
      const origP = creationRecord.participants.find((p) => p.entityId === entityId);
      if (origP && origP.acquiredAtFloor <= maxFloor) {
        knowledgeState = { status: origP.status, acquiredAtFloor: origP.acquiredAtFloor };
      }
    } else if (
      earliestRevokeFloor < Infinity &&
      earliestNonOriginatorAcq > earliestRevokeFloor
    ) {
      // Revoked without any prior non-originator acquisition -> must have been an originator at creation
      knowledgeState = { status: 'originator', acquiredAtFloor: creationFloor };
    } else if (
      (earliestRevokeFloor < Infinity || hasManualUpdateAfterMax) &&
      (cov.initiatorIds.includes(entityId) || sourceEventParticipantIds.has(entityId)) &&
      earliestNonOriginatorAcq > creationFloor
    ) {
      knowledgeState = { status: 'originator', acquiredAtFloor: creationFloor };
    }

    // 2. Graph KNOWS edge sync as of maxFloor
    if (knowledgeState === null) {
      let earliestKnowsValidFrom = Infinity;
      for (const evId of cov.sourceEventIds) {
        for (const edge of ctx?.knowsByEventId.get(evId) ?? []) {
          if (edge.fromId !== entityId) continue;
          if (Math.max(edge.validFromFloor, edge.sourceFloor) > maxFloor) continue;
          if (edge.invalidAtFloor !== undefined && edge.invalidAtFloor <= maxFloor) continue;
          if (edge.validFromFloor < earliestKnowsValidFrom) {
            earliestKnowsValidFrom = edge.validFromFloor;
          }
        }
      }
      if (earliestKnowsValidFrom <= maxFloor) {
        knowledgeState = { status: 'learned', acquiredAtFloor: earliestKnowsValidFrom };
      }
    }

    // 3. Chronological replay of history + active-branch manual participant updates/locks <= maxFloor
    type ReplayStep =
      | {
          kind: 'history';
          floorId: number;
          createdAt: number;
          seq: number;
          entry: CovenantHistoryEntry;
        }
      | {
          kind: 'manual';
          floorId: number;
          createdAt: number;
          seq: number;
          participant: CovenantParticipantKnowledge;
        };

    const steps: ReplayStep[] = [];
    let seq = 0;

    for (const entry of cov.history) {
      if (entry.floorId > maxFloor) continue;
      const targetId = getHistoryTargetEntityId(entry);
      const actorId = entry.actorId?.trim();
      if (targetId === entityId || actorId === entityId) {
        steps.push({
          kind: 'history',
          floorId: entry.floorId,
          createdAt: entry.createdAt,
          seq: seq++,
          entry,
        });
      }
    }

    for (const op of manualPartUpdates) {
      if (op.participant.entityId !== entityId) continue;
      if (op.participant.acquiredAtFloor > maxFloor) continue;
      steps.push({
        kind: 'manual',
        floorId: op.participant.acquiredAtFloor,
        createdAt: op.createdAt,
        seq: seq++,
        participant: op.participant,
      });
    }

    for (const op of activeLockSnapshots) {
      const opFloor = getCovenantOpFloor(op.sourcePath, -1);
      if (opFloor > maxFloor) continue;
      const snapP = op.snapshot?.participants.find((p) => p.entityId === entityId);
      if (!snapP || snapP.acquiredAtFloor > maxFloor) continue;
      steps.push({
        kind: 'manual',
        floorId: opFloor,
        createdAt: op.createdAt,
        seq: seq++,
        participant: snapP,
      });
    }

    steps.sort(
      (a, b) =>
        a.floorId - b.floorId ||
        a.createdAt - b.createdAt ||
        (a.kind === 'history' ? 0 : 1) - (b.kind === 'history' ? 0 : 1) ||
        a.seq - b.seq,
    );

    for (const step of steps) {
      if (step.kind === 'manual') {
        knowledgeState = {
          status: step.participant.status,
          acquiredAtFloor: step.participant.acquiredAtFloor,
        };
        continue;
      }
      const { entry } = step;
      const targetId = getHistoryTargetEntityId(entry);
      if (entry.outcome === 'learned' && targetId === entityId) {
        if (knowledgeState?.status !== 'originator') {
          knowledgeState = { status: 'learned', acquiredAtFloor: entry.floorId };
        }
      } else if (entry.outcome === 'revoked' && targetId === entityId) {
        knowledgeState = { status: 'revoked', acquiredAtFloor: entry.floorId };
      } else if (entry.outcome === 'initiated' && entry.actorId?.trim() === entityId) {
        if (!knowledgeState || knowledgeState.status === 'revoked') {
          knowledgeState = {
            status: cov.initiatorIds.includes(entityId) ? 'originator' : 'learned',
            acquiredAtFloor: cov.initiatorIds.includes(entityId)
              ? Math.min(creationFloor, entry.floorId)
              : entry.floorId,
          };
        }
      } else if (entry.outcome === 'answered' && targetId === entityId) {
        if (!knowledgeState || knowledgeState.status === 'revoked') {
          knowledgeState = {
            status: 'originator',
            acquiredAtFloor: Math.min(creationFloor, entry.floorId),
          };
        }
      } else if (entry.outcome === 'intercepted' && targetId === entityId) {
        if (!knowledgeState || knowledgeState.status === 'revoked') {
          knowledgeState = { status: 'learned', acquiredAtFloor: entry.floorId };
        }
      }
    }

    if (
      knowledgeState &&
      knowledgeState.status !== 'revoked' &&
      knowledgeState.acquiredAtFloor <= maxFloor
    ) {
      participants.push({
        entityId,
        status: knowledgeState.status,
        acquiredAtFloor: knowledgeState.acquiredAtFloor,
      });
    }
  }

  // Only show awaiting highlight when pendingOffer exists at <= maxFloor and wasn't closed at <= maxFloor
  const isAwaiting = (() => {
    const offer = cov.pendingOffer;
    if (!offer || offer.offeredAtFloor > maxFloor) return false;

    let initIdx = -1;
    let initCreatedAt = -Infinity;
    for (let i = cov.history.length - 1; i >= 0; i -= 1) {
      const entry = cov.history[i];
      if (entry.outcome === 'initiated' && entry.floorId === offer.offeredAtFloor) {
        initIdx = i;
        initCreatedAt = entry.createdAt;
        break;
      }
    }

    for (let i = 0; i < cov.history.length; i += 1) {
      const entry = cov.history[i];
      if (entry.floorId > maxFloor) continue;
      if (
        entry.outcome !== 'answered' &&
        entry.outcome !== 'intercepted' &&
        entry.outcome !== 'missed' &&
        entry.outcome !== 'refused'
      ) {
        continue;
      }
      if (
        entry.floorId > offer.offeredAtFloor ||
        (entry.floorId === offer.offeredAtFloor && (initIdx < 0 || i > initIdx))
      ) {
        return false;
      }
    }

    for (const op of overrides?.patches ?? []) {
      if (
        op.id !== cov.id ||
        !op.patch.lifecycle ||
        op.patch.lifecycle === 'awaiting_response'
      ) {
        continue;
      }
      if (!matches(op.sourcePath)) continue;
      const opFloor = getCovenantOpFloor(op.sourcePath, -1);
      if (
        opFloor <= maxFloor &&
        (opFloor > offer.offeredAtFloor ||
          (opFloor === offer.offeredAtFloor && op.createdAt >= initCreatedAt))
      ) {
        return false;
      }
    }

    return true;
  })();

  return { participants, isAwaiting };
}

export function GraphCanvas({
  graph,
  chapters,
  projectedCovenants,
  theme,
  maxFloor,
  selection,
  onSelect,
  lastRecall,
  xrayOverlay,
  onToggleXray,
  hasExtractPreset,
  hasChronicleFloors,
  onGoConfigure,
  onGoRules,
  onExtractLatest,
  isExtracting,
}: GraphCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [dimensionMode, setDimensionMode] = useState<DimensionMode>('2d');
  const [layout3dMode, setLayout3dMode] = useState<Graph3DLayoutMode>('strata');
  const [show3dHint, setShow3dHint] = useState(true);
  const [covenantOverlay, setCovenantOverlay] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<GraphViewMode>('auto');
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [showFilters, setShowFilters] = useState(false);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [showEntities, setShowEntities] = useState(true);
  const [showEvents, setShowEvents] = useState(true);
  const [showInvalidEdges, setShowInvalidEdges] = useState(true);
  const [edgeFilter, setEdgeFilter] = useState<'all' | 'causal' | 'tom' | 'state'>('all');
  const [entityKindFilter, setEntityKindFilter] = useState<EntityKind | 'all'>('all');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredKind, setHoveredKind] = useState<'node' | 'edge' | null>(null);
  const [isDraggingCanvas, setIsDraggingCanvas] = useState(false);

  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const posCacheRef = useRef<
    Map<string, { x: number; y: number; fx?: number | null; fy?: number | null }>
  >(new Map());
  const cameraRef = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const camera3dRef = useRef<Camera3D>(createDefaultCamera3D('strata'));
  const zMapRef = useRef<Map<string, number>>(new Map());
  const strataPlanesRef = useRef<ChapterStratumPlane[]>([]);
  const strataFloorBoundsRef = useRef<{ minFloor: number; maxFloor: number }>({
    minFloor: 0,
    maxFloor: 0,
  });
  const projected3dRef = useRef<{
    nodes: ProjectedNode3DRender[];
    links: ProjectedLink3DRender[];
  }>({ nodes: [], links: [] });
  const hasFitted3DRef = useRef(false);
  const prevLayout3dModeRef = useRef<Graph3DLayoutMode>('strata');
  const focusAnim3dRef = useRef<FocusAnim3D | null>(null);
  const show3dHintRef = useRef(show3dHint);
  show3dHintRef.current = show3dHint;
  const dimensionModeRef = useRef<DimensionMode>(dimensionMode);
  dimensionModeRef.current = dimensionMode;
  const layout3dModeRef = useRef<Graph3DLayoutMode>(layout3dMode);
  layout3dModeRef.current = layout3dMode;
  const sizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const needsDrawRef = useRef(true);
  const scheduleDrawRef = useRef<() => void>(() => {});
  const cancelPrewarmRef = useRef<(() => void) | null>(null);
  const hasPrewarmedRef = useRef(false);
  const hasCenteredRef = useRef(false);
  const prevNodeCountRef = useRef(0);
  const prevChatIdRef = useRef<string | null>(null);
  const userInteractedCameraRef = useRef(false);

  const requestDraw = () => {
    needsDrawRef.current = true;
    scheduleDrawRef.current();
  };

  // X-Ray highlight sets (computed before visible graph so focused mode keeps X-Ray nodes visible)
  const xraySets = useMemo(() => {
    const seeds = new Set<string>();
    const activeNodes = new Set<string>();
    const activeEdges = new Set<string>();
    if (xrayOverlay && lastRecall) {
      for (const s of lastRecall.seedScores) {
        if (s.fusedSeedScore > 0.05) seeds.add(s.nodeId);
      }
      for (const id of lastRecall.activatedEntityIds) activeNodes.add(id);
      for (const id of lastRecall.activatedEventIds) activeNodes.add(id);
      for (const id of lastRecall.bridgeEventIds) activeNodes.add(id);
      for (const id of lastRecall.activatedEdgeIds) activeEdges.add(id);
      for (const p of lastRecall.highlightedPaths) activeEdges.add(p.edgeId);
    }
    return { seeds, activeNodes, activeEdges };
  }, [xrayOverlay, lastRecall]);

  const covenantBranchContext = useMemo(() => {
    if (!projectedCovenants || !graph || maxFloor === null || projectedCovenants.covenants.size === 0) {
      return null;
    }
    return buildCovenantBranchSliceContext(projectedCovenants, graph);
  }, [projectedCovenants, graph, maxFloor]);

  const activeCovenantCount = useMemo(() => {
    if (!projectedCovenants) return 0;
    if (!graph) {
      let count = 0;
      for (const c of projectedCovenants.covenants.values()) {
        if (!c.vetoed && c.lifecycle !== 'retired' && c.lifecycle !== 'broken') count += 1;
      }
      return count;
    }
    let count = 0;
    for (const c of projectedCovenants.covenants.values()) {
      if (isCovenantActiveAtFloor(c, graph, projectedCovenants, maxFloor, covenantBranchContext).active) {
        count += 1;
      }
    }
    return count;
  }, [projectedCovenants, graph, maxFloor, covenantBranchContext]);

  const covenantLayerData = useMemo(() => {
    const arcs: CovenantCanvasArc[] = [];
    const nodeIds = new Set<string>();
    if (!covenantOverlay || !projectedCovenants || !graph) {
      return { arcs, nodeIds };
    }
    const pairCounts = new Map<string, number>();
    for (const cov of projectedCovenants.covenants.values()) {
      const slice = resolveCovenantTimeSlice(
        cov,
        graph,
        projectedCovenants,
        maxFloor,
        covenantBranchContext,
      );
      if (!slice || slice.participants.length === 0) continue;

      const validParticipants = slice.participants;

      const validSourceEventId = cov.sourceEventIds.find((evId) => {
        const ev = graph.events.get(evId);
        return Boolean(ev && (maxFloor === null || ev.floorId <= maxFloor));
      });

      const fallbackAnchorEntityId =
        validParticipants.find((p) => p.status === 'originator')?.entityId ??
        cov.initiatorIds.find((id) => validParticipants.some((p) => p.entityId === id)) ??
        validParticipants[0].entityId;

      const anchorId = validSourceEventId ?? fallbackAnchorEntityId;
      const isAwaiting = slice.isAwaiting;

      for (const participant of validParticipants) {
        if (participant.entityId === anchorId) continue;
        const pairKey =
          anchorId < participant.entityId
            ? `${anchorId}::${participant.entityId}`
            : `${participant.entityId}::${anchorId}`;
        const idx = pairCounts.get(pairKey) ?? 0;
        pairCounts.set(pairKey, idx + 1);
        const sign = idx % 2 === 0 ? 1 : -1;
        const curveOffset = sign * (32 + Math.floor(idx / 2) * 24);

        nodeIds.add(anchorId);
        nodeIds.add(participant.entityId);
        arcs.push({
          id: `cov-arc::${cov.id}::${anchorId}::${participant.entityId}`,
          covenantId: cov.id,
          title: cov.title,
          sourceId: anchorId,
          targetId: participant.entityId,
          status: participant.status,
          acquiredAtFloor: participant.acquiredAtFloor,
          isAwaiting,
          curveOffset,
        });
      }
    }
    return { arcs, nodeIds };
  }, [covenantOverlay, projectedCovenants, graph, maxFloor, covenantBranchContext]);

  // Only re-run graph projection on selection change when in ego mode
  const egoSelection = viewMode === 'ego' ? selection : null;

  // Build filtered visible nodes & links
  const { visibleNodes, visibleLinks, stats, viewMeta } = useMemo(() => {
    if (!graph) {
      return {
        visibleNodes: [] as SimNode[],
        visibleLinks: [] as SimLink[],
        stats: { entities: 0, events: 0, edges: 0, invalidEdges: 0 },
        viewMeta: {
          totalGraphNodes: 0,
          requestedMode: 'all' as Exclude<GraphViewMode, 'auto'>,
          activeMode: 'all' as Exclude<GraphViewMode, 'auto'>,
          isAutoFocused: false,
          egoFallback: false,
          maxVisibleFloor: 0,
        },
      };
    }

    const totalGraphNodes = graph.entities.size + graph.events.size;
    const isAutoFocused = viewMode === 'auto' && totalGraphNodes > AUTO_FOCUS_THRESHOLD;
    const requestedMode: Exclude<GraphViewMode, 'auto'> =
      viewMode === 'auto' ? (isAutoFocused ? 'focused' : 'all') : viewMode;

    const isEdgeAllowed = (edge: GraphEdge): { allowed: boolean; isInvalid: boolean } => {
      if (maxFloor !== null && edge.validFromFloor > maxFloor) {
        return { allowed: false, isInvalid: false };
      }
      const isInvalid =
        edge.invalidAtFloor !== undefined &&
        (maxFloor === null || edge.invalidAtFloor <= maxFloor);
      if (isInvalid && !showInvalidEdges) {
        return { allowed: false, isInvalid: true };
      }
      if (edgeFilter === 'causal') {
        if (!['CAUSES', 'ENABLES', 'FULFILLS', 'CONTRADICTS'].includes(edge.kind)) {
          return { allowed: false, isInvalid };
        }
      } else if (edgeFilter === 'tom') {
        if (!['KNOWS', 'UNAWARE_OF', 'MISBELIEVES', 'CONCEALS'].includes(edge.kind)) {
          return { allowed: false, isInvalid };
        }
      } else if (edgeFilter === 'state') {
        if (edge.kind !== 'STATE') {
          return { allowed: false, isInvalid };
        }
      }
      return { allowed: true, isInvalid };
    };

    const isEventLoopOpen = (ev: EventNode): boolean =>
      ev.openLoop?.status === 'open' ||
      (ev.openLoop !== undefined &&
        maxFloor !== null &&
        ev.openLoop.resolvedAtFloor !== undefined &&
        ev.openLoop.resolvedAtFloor > maxFloor);

    const q = searchQuery.trim().toLowerCase();
    const entityMatchesQuery = (entity: EntityNode): boolean =>
      entity.name.toLowerCase().includes(q) ||
      entity.id.toLowerCase().includes(q) ||
      entity.summary.toLowerCase().includes(q) ||
      entity.aliases.some((a) => a.toLowerCase().includes(q));

    const getEventFloorClock = (ev: EventNode) =>
      graph.timeline?.active ? graph.timeline.floorClocks.get(ev.floorId) : undefined;

    const eventMatchesQuery = (ev: EventNode): boolean => {
      const floorClock = getEventFloorClock(ev);
      const clockText = floorClock?.spanLabel ?? floorClock?.label;
      return (
        ev.atom.toLowerCase().includes(q) ||
        ev.id.toLowerCase().includes(q) ||
        (ev.sceneTag?.toLowerCase().includes(q) ?? false) ||
        (clockText?.toLowerCase().includes(q) ?? false) ||
        ev.verbatimQuotes.some((quote) => quote.toLowerCase().includes(q))
      );
    };

    // Resolve ego seed nodes when ego mode is requested
    const egoSeedIds: string[] = [];
    if (requestedMode === 'ego' && egoSelection) {
      if (egoSelection.kind === 'entity') {
        const entity = graph.entities.get(egoSelection.id);
        if (entity && (maxFloor === null || entity.firstFloor <= maxFloor)) {
          egoSeedIds.push(entity.id);
        }
      } else if (egoSelection.kind === 'event') {
        const ev = graph.events.get(egoSelection.id);
        if (ev && (maxFloor === null || ev.floorId <= maxFloor)) {
          egoSeedIds.push(ev.id);
        }
      } else if (egoSelection.kind === 'edge') {
        const edge = graph.edges.get(egoSelection.id);
        if (edge && (maxFloor === null || edge.validFromFloor <= maxFloor)) {
          const fromEntity = graph.entities.get(edge.fromId);
          const fromEvent = graph.events.get(edge.fromId);
          if (
            (fromEntity && (maxFloor === null || fromEntity.firstFloor <= maxFloor)) ||
            (fromEvent && (maxFloor === null || fromEvent.floorId <= maxFloor))
          ) {
            egoSeedIds.push(edge.fromId);
          }
          const toEntity = graph.entities.get(edge.toId);
          const toEvent = graph.events.get(edge.toId);
          if (
            (toEntity && (maxFloor === null || toEntity.firstFloor <= maxFloor)) ||
            (toEvent && (maxFloor === null || toEvent.floorId <= maxFloor))
          ) {
            egoSeedIds.push(edge.toId);
          }
        }
      }
    }

    const egoFallback = requestedMode === 'ego' && egoSeedIds.length === 0;
    const activeMode: Exclude<GraphViewMode, 'auto'> = egoFallback ? 'focused' : requestedMode;

    // Compute maxVisibleFloor across time-valid events
    let maxVisibleFloor = -Infinity;
    for (const ev of graph.events.values()) {
      if (maxFloor !== null && ev.floorId > maxFloor) continue;
      if (ev.floorId > maxVisibleFloor) maxVisibleFloor = ev.floorId;
    }
    if (maxVisibleFloor === -Infinity) {
      maxVisibleFloor = maxFloor ?? 0;
    }

    // Collect X-Ray forced node IDs (active nodes, seeds, and endpoints of active edges)
    const xrayForcedIds = new Set<string>();
    if (xrayOverlay) {
      for (const id of xraySets.seeds) xrayForcedIds.add(id);
      for (const id of xraySets.activeNodes) xrayForcedIds.add(id);
      for (const edgeId of xraySets.activeEdges) {
        const edge = graph.edges.get(edgeId);
        if (edge) {
          xrayForcedIds.add(edge.fromId);
          xrayForcedIds.add(edge.toId);
        }
      }
    }

    // Compute allowed node subset for focused / ego modes
    let allowedNodeIds: Set<string> | null = null;

    if (activeMode === 'focused') {
      const keptEventIds = new Set<string>();
      const keptEntityIds = new Set<string>();
      const recentCutoff = maxVisibleFloor - FOCUSED_RECENT_FLOORS;
      const entityRankDegree = new Map<string, number>();

      for (const ev of graph.events.values()) {
        if (maxFloor !== null && ev.floorId > maxFloor) continue;
        for (const eid of ev.actorIds) {
          if (graph.entities.has(eid)) {
            entityRankDegree.set(eid, (entityRankDegree.get(eid) ?? 0) + 1);
          }
        }
        for (const eid of ev.targetIds) {
          if (graph.entities.has(eid)) {
            entityRankDegree.set(eid, (entityRankDegree.get(eid) ?? 0) + 1);
          }
        }

        const shouldKeepEvent =
          isEventLoopOpen(ev) ||
          ev.floorId >= recentCutoff ||
          (q.length > 0 && eventMatchesQuery(ev)) ||
          (xrayOverlay && xrayForcedIds.has(ev.id));

        if (shouldKeepEvent) {
          keptEventIds.add(ev.id);
          for (const eid of ev.actorIds) {
            if (graph.entities.has(eid)) keptEntityIds.add(eid);
          }
          for (const eid of ev.targetIds) {
            if (graph.entities.has(eid)) keptEntityIds.add(eid);
          }
        }
      }

      for (const edge of graph.edges.values()) {
        const { allowed } = isEdgeAllowed(edge);
        if (!allowed) continue;
        const fromIsEntity = graph.entities.has(edge.fromId);
        const toIsEntity = graph.entities.has(edge.toId);
        if (fromIsEntity) {
          entityRankDegree.set(edge.fromId, (entityRankDegree.get(edge.fromId) ?? 0) + 1);
        }
        if (toIsEntity) {
          entityRankDegree.set(edge.toId, (entityRankDegree.get(edge.toId) ?? 0) + 1);
        }
        if (keptEventIds.has(edge.fromId) && toIsEntity) {
          keptEntityIds.add(edge.toId);
        } else if (keptEventIds.has(edge.toId) && fromIsEntity) {
          keptEntityIds.add(edge.fromId);
        }
      }

      const candidateEntities: Array<{ id: string; deg: number; floor: number }> = [];
      for (const entity of graph.entities.values()) {
        if (maxFloor !== null && entity.firstFloor > maxFloor) continue;
        if (entityKindFilter !== 'all' && entity.kind !== entityKindFilter) continue;
        candidateEntities.push({
          id: entity.id,
          deg: entityRankDegree.get(entity.id) ?? 0,
          floor: entity.firstFloor,
        });
      }
      candidateEntities.sort(
        (a, b) => b.deg - a.deg || b.floor - a.floor || a.id.localeCompare(b.id),
      );
      for (let i = 0; i < Math.min(FOCUSED_TOP_ENTITIES, candidateEntities.length); i += 1) {
        keptEntityIds.add(candidateEntities[i].id);
      }

      if (q.length > 0) {
        for (const entity of graph.entities.values()) {
          if (maxFloor !== null && entity.firstFloor > maxFloor) continue;
          if (entityMatchesQuery(entity)) keptEntityIds.add(entity.id);
        }
      }

      if (xrayOverlay) {
        for (const id of xrayForcedIds) {
          if (graph.entities.has(id)) keptEntityIds.add(id);
          if (graph.events.has(id)) keptEventIds.add(id);
        }
      }

      if (covenantOverlay) {
        for (const id of covenantLayerData.nodeIds) {
          if (graph.entities.has(id)) keptEntityIds.add(id);
          if (graph.events.has(id)) keptEventIds.add(id);
        }
      }

      allowedNodeIds = new Set<string>();
      for (const id of keptEntityIds) allowedNodeIds.add(id);
      for (const id of keptEventIds) allowedNodeIds.add(id);
    } else if (activeMode === 'ego') {
      const fullAdj = new Map<string, Set<string>>();
      const addAdj = (a: string, b: string) => {
        if (a === b) return;
        let sa = fullAdj.get(a);
        if (!sa) {
          sa = new Set<string>();
          fullAdj.set(a, sa);
        }
        sa.add(b);
        let sb = fullAdj.get(b);
        if (!sb) {
          sb = new Set<string>();
          fullAdj.set(b, sb);
        }
        sb.add(a);
      };

      for (const edge of graph.edges.values()) {
        const { allowed } = isEdgeAllowed(edge);
        if (!allowed) continue;
        addAdj(edge.fromId, edge.toId);
      }
      for (const ev of graph.events.values()) {
        if (maxFloor !== null && ev.floorId > maxFloor) continue;
        for (const eid of ev.actorIds) {
          if (graph.entities.has(eid)) addAdj(ev.id, eid);
        }
        for (const eid of ev.targetIds) {
          if (graph.entities.has(eid)) addAdj(ev.id, eid);
        }
      }

      const egoNodes = new Set<string>(egoSeedIds);
      const hop1 = new Set<string>();
      for (const seed of egoSeedIds) {
        for (const nb of fullAdj.get(seed) ?? []) {
          egoNodes.add(nb);
          hop1.add(nb);
        }
      }
      for (const n1 of hop1) {
        for (const nb of fullAdj.get(n1) ?? []) {
          egoNodes.add(nb);
        }
      }
      allowedNodeIds = egoNodes;
    }

    const effectiveShowEntities = showEntities;
    const effectiveShowEvents = activeMode === 'entities' ? false : showEvents;

    const nodeMap = new Map<string, SimNode>();
    const rawLinks: SimLink[] = [];
    const degreeMap = new Map<string, number>();

    let entityCount = 0;
    let eventCount = 0;

    if (effectiveShowEntities) {
      for (const entity of graph.entities.values()) {
        if (maxFloor !== null && entity.firstFloor > maxFloor) continue;
        if (allowedNodeIds && !allowedNodeIds.has(entity.id)) continue;
        if (entityKindFilter !== 'all' && entity.kind !== entityKindFilter) continue;
        if (q && !entityMatchesQuery(entity)) continue;
        entityCount += 1;
        nodeMap.set(entity.id, {
          id: entity.id,
          nodeType: 'entity',
          label: entity.name,
          sublabel: ENTITY_KIND_LABELS[entity.kind],
          radius: 17,
          degree: 0,
          locked: Boolean(entity.locked),
          entity,
          hasOpenLoop: false,
        });
      }
    }

    if (effectiveShowEvents) {
      for (const ev of graph.events.values()) {
        if (maxFloor !== null && ev.floorId > maxFloor) continue;
        if (allowedNodeIds && !allowedNodeIds.has(ev.id)) continue;
        if (q && !eventMatchesQuery(ev)) continue;
        eventCount += 1;
        const floorClock = getEventFloorClock(ev);
        nodeMap.set(ev.id, {
          id: ev.id,
          nodeType: 'event',
          label: truncateText(ev.atom, 18),
          sublabel: floorClock ? `#${ev.floorId} · ${floorClock.label}` : `#${ev.floorId}`,
          radius: 15,
          degree: 0,
          locked: Boolean(ev.locked),
          event: ev,
          hasOpenLoop: isEventLoopOpen(ev),
        });
      }
    }

    let invalidEdgesCount = 0;
    const pairBuckets = new Map<string, SimLink[]>();
    const explicitPairs = new Set<string>();

    for (const edge of graph.edges.values()) {
      if (maxFloor !== null && edge.validFromFloor > maxFloor) continue;
      if (!nodeMap.has(edge.fromId) || !nodeMap.has(edge.toId)) continue;

      const pairKey =
        edge.fromId < edge.toId
          ? `${edge.fromId}::${edge.toId}`
          : `${edge.toId}::${edge.fromId}`;
      explicitPairs.add(pairKey);

      const { allowed, isInvalid } = isEdgeAllowed(edge);
      if (isInvalid) {
        invalidEdgesCount += 1;
      }
      if (!allowed) continue;

      degreeMap.set(edge.fromId, (degreeMap.get(edge.fromId) ?? 0) + 1);
      degreeMap.set(edge.toId, (degreeMap.get(edge.toId) ?? 0) + 1);

      const link: SimLink = {
        id: edge.id,
        edge,
        source: edge.fromId,
        target: edge.toId,
        sourceId: edge.fromId,
        targetId: edge.toId,
        isInvalid,
        isTomGap: TOM_GAP_EDGE_KINDS.has(edge.kind),
        curveOffset: 16,
      };
      rawLinks.push(link);

      const bucket = pairBuckets.get(pairKey) ?? [];
      bucket.push(link);
      pairBuckets.set(pairKey, bucket);
    }

    // Fan out parallel edges between the same node pair cleanly
    for (const bucket of pairBuckets.values()) {
      const n = bucket.length;
      bucket.forEach((link, idx) => {
        if (n === 1) {
          link.curveOffset = 18;
        } else {
          const spread = (idx - (n - 1) / 2) * 34;
          link.curveOffset = spread === 0 ? 12 : spread;
        }
      });
    }

    const explicitEdgeCount = rawLinks.length;

    // Add lightweight read-only participation links between visible events and their visible
    // actors/targets when no explicit GraphEdge connects the pair
    const participationLinks: SimLink[] = [];
    const participationPairs = new Set<string>();
    if (effectiveShowEvents && effectiveShowEntities) {
      for (const node of nodeMap.values()) {
        if (node.nodeType !== 'event' || !node.event) continue;
        const ev = node.event;
        const participantIds = [...ev.actorIds, ...ev.targetIds];
        for (const entityId of participantIds) {
          if (!entityId || entityId === ev.id) continue;
          const entityNode = nodeMap.get(entityId);
          if (!entityNode || entityNode.nodeType !== 'entity') continue;

          const pairKey =
            ev.id < entityId ? `${ev.id}::${entityId}` : `${entityId}::${ev.id}`;
          if (explicitPairs.has(pairKey) || participationPairs.has(pairKey)) continue;
          participationPairs.add(pairKey);

          participationLinks.push({
            id: `mg-part::${ev.id}::${entityId}`,
            source: entityId,
            target: ev.id,
            sourceId: entityId,
            targetId: ev.id,
            isInvalid: false,
            isTomGap: false,
            isParticipation: true,
            curveOffset: 0,
          });
        }
      }
    }

    const nodes = Array.from(nodeMap.values()).map((n) => {
      const deg = degreeMap.get(n.id) ?? 0;
      n.degree = deg;
      n.radius =
        n.nodeType === 'entity'
          ? Math.min(28, 15 + Math.sqrt(deg) * 3.4)
          : Math.min(22, 13 + (n.event?.salience ?? 0.5) * 6);
      const cached = posCacheRef.current.get(n.id);
      if (cached) {
        n.x = cached.x;
        n.y = cached.y;
        if (cached.fx !== undefined) n.fx = cached.fx;
        if (cached.fy !== undefined) n.fy = cached.fy;
      }
      return n;
    });

    return {
      visibleNodes: nodes,
      visibleLinks: [...participationLinks, ...rawLinks],
      stats: {
        entities: entityCount,
        events: eventCount,
        edges: explicitEdgeCount,
        invalidEdges: invalidEdgesCount,
      },
      viewMeta: {
        totalGraphNodes,
        requestedMode,
        activeMode,
        isAutoFocused,
        egoFallback,
        maxVisibleFloor,
      },
    };
  }, [
    graph,
    maxFloor,
    searchQuery,
    viewMode,
    egoSelection,
    xrayOverlay,
    xraySets,
    covenantOverlay,
    covenantLayerData,
    showEntities,
    showEvents,
    showInvalidEdges,
    edgeFilter,
    entityKindFilter,
  ]);

  // Focal spotlight 1~2 hop neighborhood calculation
  const spotlight = useMemo(() => {
    const focusNodeId =
      hoveredKind === 'node' && hoveredId
        ? hoveredId
        : selection && selection.kind !== 'edge'
          ? selection.id
          : null;
    const focusEdgeId =
      hoveredKind === 'edge' && hoveredId
        ? hoveredId
        : selection?.kind === 'edge'
          ? selection.id
          : null;

    if (!focusNodeId && !focusEdgeId) return null;

    const adj = new Map<string, Array<{ neighbor: string; edgeId: string }>>();
    for (const l of visibleLinks) {
      const a = adj.get(l.sourceId) ?? [];
      a.push({ neighbor: l.targetId, edgeId: l.id });
      adj.set(l.sourceId, a);
      const b = adj.get(l.targetId) ?? [];
      b.push({ neighbor: l.sourceId, edgeId: l.id });
      adj.set(l.targetId, b);
    }

    const hop1Nodes = new Set<string>();
    const hop2Nodes = new Set<string>();
    const hotEdges = new Set<string>();

    if (focusEdgeId) {
      const targetLink = visibleLinks.find((l) => l.id === focusEdgeId);
      if (targetLink) {
        hop1Nodes.add(targetLink.sourceId);
        hop1Nodes.add(targetLink.targetId);
        hotEdges.add(targetLink.id);
      }
      return { primaryId: focusEdgeId, hop1Nodes, hop2Nodes, hotEdges };
    }

    if (focusNodeId) {
      hop1Nodes.add(focusNodeId);
      const firstRing = adj.get(focusNodeId) ?? [];
      for (const item of firstRing) {
        hop1Nodes.add(item.neighbor);
        hotEdges.add(item.edgeId);
      }
      // 2nd hop subtle glow
      for (const n1 of Array.from(hop1Nodes)) {
        if (n1 === focusNodeId) continue;
        for (const item of adj.get(n1) ?? []) {
          if (!hop1Nodes.has(item.neighbor)) {
            hop2Nodes.add(item.neighbor);
          }
          hotEdges.add(item.edgeId);
        }
      }
      return { primaryId: focusNodeId, hop1Nodes, hop2Nodes, hotEdges };
    }
    return null;
  }, [hoveredId, hoveredKind, selection, visibleLinks]);

  const spotlightRef = useRef(spotlight);
  spotlightRef.current = spotlight;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const hoveredRef = useRef({ id: hoveredId, kind: hoveredKind });
  hoveredRef.current = { id: hoveredId, kind: hoveredKind };
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const xrayRef = useRef({ enabled: xrayOverlay, sets: xraySets });
  xrayRef.current = { enabled: xrayOverlay, sets: xraySets };
  const covenantLayerRef = useRef({
    enabled: covenantOverlay,
    arcs: covenantLayerData.arcs,
    nodeIds: covenantLayerData.nodeIds,
  });
  covenantLayerRef.current = {
    enabled: covenantOverlay,
    arcs: covenantLayerData.arcs,
    nodeIds: covenantLayerData.nodeIds,
  };

  // Reset viewMode & covenantOverlay when switching chats
  useEffect(() => {
    setViewMode('auto');
    setCovenantOverlay(false);
  }, [graph?.chatId]);

  const handleChangeViewMode = (nextMode: GraphViewMode) => {
    setViewMode(nextMode);
    userInteractedCameraRef.current = false;
    hasCenteredRef.current = false;
    hasFitted3DRef.current = false;
  };

  const dismiss3dHint = () => {
    if (show3dHintRef.current) {
      show3dHintRef.current = false;
      setShow3dHint(false);
    }
  };

  const sync3DCoordinates = (
    nodes: SimNode[],
    links: SimLink[],
    mode: Graph3DLayoutMode,
    currentChapters: ChapterSummaryNode[] | undefined,
    currentMaxFloor: number | null,
  ) => {
    const nodeInputs: Node3DInput[] = nodes.map((n) => {
      let floorMin = 0;
      let floorMax = 0;
      if (n.nodeType === 'event' && n.event) {
        floorMin = n.event.floorId;
        floorMax = n.event.floorId;
      } else if (n.nodeType === 'entity' && n.entity) {
        floorMin = n.entity.firstFloor;
        floorMax =
          currentMaxFloor !== null
            ? Math.max(floorMin, Math.min(n.entity.lastFloor, currentMaxFloor))
            : Math.max(floorMin, n.entity.lastFloor);
      }
      return {
        id: n.id,
        nodeType: n.nodeType,
        x: n.x ?? 0,
        y: n.y ?? 0,
        z: zMapRef.current.get(n.id),
        radius: n.radius,
        floorMin,
        floorMax,
        degree: n.degree,
      };
    });

    if (mode === 'strata') {
      const validChapters: ChapterStratumInput[] = [];
      for (const ch of currentChapters ?? []) {
        if (ch.status !== 'ok') continue;
        if (currentMaxFloor !== null && ch.floorStart > currentMaxFloor) continue;
        const clampedEnd =
          currentMaxFloor !== null ? Math.min(ch.floorEnd, currentMaxFloor) : ch.floorEnd;
        if (clampedEnd < ch.floorStart) continue;
        validChapters.push({
          id: ch.id,
          title: ch.title,
          floorStart: ch.floorStart,
          floorEnd: clampedEnd,
          storyTimeSpan: ch.storyTimeSpan,
        });
      }
      const res = computeStrataZMap(nodeInputs, validChapters);
      zMapRef.current = res.zById;
      strataPlanesRef.current = res.strataPlanes;
      strataFloorBoundsRef.current = { minFloor: res.minFloor, maxFloor: res.maxFloor };
    } else {
      const linkInputs: Link3DInput[] = links.map((l) => ({
        id: l.id,
        sourceId: l.sourceId,
        targetId: l.targetId,
        isParticipation: l.isParticipation,
      }));
      zMapRef.current = stepCloudZLayout(nodeInputs, linkInputs, zMapRef.current);
      strataPlanesRef.current = [];
    }
  };

  const fitCamera3DToNodes = (resetAngles = true, modeOverride?: Graph3DLayoutMode) => {
    const mode = modeOverride ?? layout3dModeRef.current;
    const { w, h } = sizeRef.current;
    const nodes = nodesRef.current;
    focusAnim3dRef.current = null;
    const baseCam = resetAngles ? createDefaultCamera3D(mode) : camera3dRef.current;
    if (nodes.length === 0 || w <= 0 || h <= 0) {
      camera3dRef.current = baseCam;
      requestDraw();
      return;
    }
    const pts = nodes.map((n) => ({
      x: n.x ?? 0,
      y: n.y ?? 0,
      z: zMapRef.current.get(n.id) ?? 0,
    }));
    camera3dRef.current = fitCamera3D(pts, { width: w, height: h }, baseCam);
    hasFitted3DRef.current = true;
    requestDraw();
  };

  const focusOn3DPoint = (tx: number, ty: number, tz: number) => {
    userInteractedCameraRef.current = true;
    dismiss3dHint();
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cam = camera3dRef.current;
    if (reducedMotion) {
      focusAnim3dRef.current = null;
      camera3dRef.current = { ...cam, targetX: tx, targetY: ty, targetZ: tz };
      requestDraw();
      return;
    }
    focusAnim3dRef.current = {
      startTime: -1,
      duration: 260,
      fromX: cam.targetX,
      fromY: cam.targetY,
      fromZ: cam.targetZ,
      toX: tx,
      toY: ty,
      toZ: tz,
    };
    requestDraw();
  };

  const handleChangeDimensionMode = (nextMode: DimensionMode) => {
    if (nextMode === dimensionModeRef.current) return;
    focusAnim3dRef.current = null;
    setIsDraggingCanvas(false);
    setHoveredId(null);
    setHoveredKind(null);
    dimensionModeRef.current = nextMode;
    setDimensionMode(nextMode);
    if (nextMode === '2d') {
      if (!hasCenteredRef.current && nodesRef.current.length > 0 && sizeRef.current.w > 0 && sizeRef.current.h > 0) {
        fitToView();
        hasCenteredRef.current = true;
      } else {
        requestDraw();
      }
    }
  };

  const handleChangeLayout3dMode = (nextMode: Graph3DLayoutMode) => {
    if (nextMode === layout3dModeRef.current) return;
    focusAnim3dRef.current = null;
    layout3dModeRef.current = nextMode;
    setLayout3dMode(nextMode);
  };

  // Fit viewport to current nodes
  const fitToView = () => {
    if (dimensionModeRef.current === '3d') {
      fitCamera3DToNodes(true);
      return;
    }
    const nodes = nodesRef.current;
    const { w, h } = sizeRef.current;
    if (nodes.length === 0 || w === 0 || h === 0) {
      cameraRef.current = { x: w * 0.5, y: h * 0.5, k: 1 };
      requestDraw();
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const isNarrow = w <= 768;
    const pad = isNarrow ? 52 : 96;
    const bw = Math.max(120, maxX - minX + pad * 2);
    const bh = Math.max(120, maxY - minY + pad * 2);
    const bottomReserve = isNarrow ? 56 : 70;
    const k = Math.max(0.35, Math.min(1.45, Math.min(w / bw, (h - bottomReserve) / bh)));
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    cameraRef.current = {
      x: w * 0.5 - cx * k,
      y: (h - (isNarrow ? 36 : 56)) * 0.5 - cy * k,
      k,
    };
    hasCenteredRef.current = true;
    requestDraw();
  };

  const zoomBy = (factor: number) => {
    const { w, h } = sizeRef.current;
    if (w <= 0 || h <= 0) return;
    userInteractedCameraRef.current = true;
    if (dimensionModeRef.current === '3d') {
      focusAnim3dRef.current = null;
      dismiss3dHint();
      camera3dRef.current = zoomCamera3D(camera3dRef.current, factor > 0 ? 1 / factor : 1);
      requestDraw();
      return;
    }
    const cx = w * 0.5;
    const cy = h * 0.5;
    const cam = cameraRef.current;
    const nextK = Math.max(0.25, Math.min(3.2, cam.k * factor));
    const ratio = nextK / cam.k;
    cameraRef.current = {
      x: cx - (cx - cam.x) * ratio,
      y: cy - (cy - cam.y) * ratio,
      k: nextK,
    };
    requestDraw();
  };

  const focusOnWorldPoint = (wx: number, wy: number, targetScale?: number) => {
    const { w, h } = sizeRef.current;
    userInteractedCameraRef.current = true;
    const k = targetScale ?? Math.max(cameraRef.current.k, 1.15);
    cameraRef.current = {
      x: w * 0.5 - wx * k,
      y: (h - 50) * 0.5 - wy * k,
      k,
    };
    requestDraw();
  };

  // Setup / update d3-force simulation
  useEffect(() => {
    const currentChatId = graph?.chatId ?? null;
    if (prevChatIdRef.current !== currentChatId) {
      prevChatIdRef.current = currentChatId;
      posCacheRef.current.clear();
      zMapRef.current.clear();
      strataPlanesRef.current = [];
      projected3dRef.current = { nodes: [], links: [] };
      focusAnim3dRef.current = null;
      hasPrewarmedRef.current = false;
      hasCenteredRef.current = false;
      hasFitted3DRef.current = false;
      prevNodeCountRef.current = 0;
      userInteractedCameraRef.current = false;
    }

    cancelPrewarmRef.current?.();
    cancelPrewarmRef.current = null;

    nodesRef.current = visibleNodes;
    linksRef.current = visibleLinks;

    if (simRef.current) {
      simRef.current.stop();
    }

    if (visibleNodes.length === 0) {
      prevNodeCountRef.current = 0;
      hasPrewarmedRef.current = false;
      hasCenteredRef.current = false;
      userInteractedCameraRef.current = false;
      requestDraw();
      return;
    }

    const isFreshGraph = prevNodeCountRef.current === 0 || !hasPrewarmedRef.current;
    prevNodeCountRef.current = visibleNodes.length;
    const isLargeGraph = visibleNodes.length > LARGE_GRAPH_SIM_THRESHOLD;

    let uncachedCount = 0;
    for (const n of visibleNodes) {
      if (!posCacheRef.current.has(n.id)) uncachedCount += 1;
    }

    if (isLargeGraph && uncachedCount > 0) {
      assignDeterministicRingPositions(visibleNodes, posCacheRef.current);
    }

    const sim = forceSimulation<SimNode>(visibleNodes)
      .force(
        'link',
        forceLink<SimNode, SimLink>(visibleLinks)
          .id((d) => d.id)
          .distance((d) => (d.isParticipation ? 96 : d.isTomGap ? 132 : 108))
          .strength((d) => (d.isParticipation ? 0.24 : d.isInvalid ? 0.22 : 0.55)),
      )
      .force('charge', forceManyBody<SimNode>().strength(-320).distanceMax(440).theta(1.15))
      .force('center', forceCenter(0, 0).strength(0.08))
      .force('x', forceX(0).strength(0.04))
      .force('y', forceY(0).strength(0.04))
      .force(
        'collide',
        forceCollide<SimNode>()
          .radius((d) => d.radius + 26)
          .iterations(isLargeGraph ? 1 : 2),
      )
      .alphaDecay(isLargeGraph ? 0.055 : 0.032)
      .on('tick', () => {
        for (const n of visibleNodes) {
          if (n.x !== undefined && n.y !== undefined) {
            posCacheRef.current.set(n.id, {
              x: n.x,
              y: n.y,
              fx: n.fx,
              fy: n.fy,
            });
          }
        }
        requestDraw();
      });

    simRef.current = sim;

    let settleFitTimer: number | null = null;
    let prewarmRafId = 0;
    let disposed = false;

    if (!isLargeGraph) {
      // Small/medium graph (<= 120 nodes): fast synchronous pre-warm
      if (isFreshGraph) {
        sim.tick(60);
        for (const n of visibleNodes) {
          if (n.x !== undefined && n.y !== undefined) {
            posCacheRef.current.set(n.id, { x: n.x, y: n.y });
          }
        }
        hasPrewarmedRef.current = true;
        hasCenteredRef.current = false;
        userInteractedCameraRef.current = false;
      }

      if (dimensionModeRef.current === '2d' && !hasCenteredRef.current && sizeRef.current.w > 0 && sizeRef.current.h > 0) {
        fitToView();
        hasCenteredRef.current = true;
      }

      if (dimensionModeRef.current === '2d' && (isFreshGraph || !hasCenteredRef.current)) {
        settleFitTimer = window.setTimeout(() => {
          if (
            dimensionModeRef.current === '2d' &&
            !userInteractedCameraRef.current &&
            nodesRef.current.length > 0 &&
            sizeRef.current.w > 0 &&
            sizeRef.current.h > 0
          ) {
            fitToView();
            hasCenteredRef.current = true;
          }
        }, 160);
      }
    } else {
      // Large graph (> 120 nodes): never block main thread; chunked rAF micro-step prewarm
      const shouldChunkPrewarm = isFreshGraph || uncachedCount > 20;

      if (dimensionModeRef.current === '2d' && !hasCenteredRef.current && sizeRef.current.w > 0 && sizeRef.current.h > 0) {
        fitToView();
        hasCenteredRef.current = true;
      }

      if (shouldChunkPrewarm) {
        sim.stop();
        let completedTicks = 0;
        const cancelPrewarm = () => {
          disposed = true;
          if (prewarmRafId !== 0) {
            cancelAnimationFrame(prewarmRafId);
            prewarmRafId = 0;
          }
        };
        cancelPrewarmRef.current = cancelPrewarm;

        const stepPrewarm = () => {
          prewarmRafId = 0;
          if (disposed) return;

          const remaining = PREWARM_MAX_TICKS - completedTicks;
          const stepCount = Math.min(PREWARM_TICKS_PER_FRAME, remaining);
          if (stepCount > 0 && sim.alpha() > sim.alphaMin()) {
            sim.tick(stepCount);
            completedTicks += stepCount;
            for (const n of visibleNodes) {
              if (n.x !== undefined && n.y !== undefined) {
                posCacheRef.current.set(n.id, {
                  x: n.x,
                  y: n.y,
                  fx: n.fx,
                  fy: n.fy,
                });
              }
            }
            requestDraw();
          }

          if (completedTicks < PREWARM_MAX_TICKS && sim.alpha() > sim.alphaMin()) {
            prewarmRafId = requestAnimationFrame(stepPrewarm);
          } else {
            hasPrewarmedRef.current = true;
            cancelPrewarmRef.current = null;
            if (
              !userInteractedCameraRef.current &&
              nodesRef.current.length > 0 &&
              sizeRef.current.w > 0 &&
              sizeRef.current.h > 0
            ) {
              if (dimensionModeRef.current === '3d') {
                if (layout3dModeRef.current === 'cloud') {
                  sync3DCoordinates(nodesRef.current, linksRef.current, 'cloud', chapters, maxFloor);
                }
                fitCamera3DToNodes(true);
              } else {
                fitToView();
                hasCenteredRef.current = true;
              }
            }
            if (sim.alpha() > 0.08) {
              sim.alphaMin(0.03).restart();
            } else {
              sim.stop();
            }
          }
        };

        prewarmRafId = requestAnimationFrame(stepPrewarm);
      } else {
        sim.alphaMin(0.03);
      }
    }

    requestDraw();

    return () => {
      disposed = true;
      if (prewarmRafId !== 0) {
        cancelAnimationFrame(prewarmRafId);
      }
      cancelPrewarmRef.current = null;
      if (settleFitTimer !== null) {
        window.clearTimeout(settleFitTimer);
      }
      sim.stop();
    };
  }, [graph?.chatId, visibleNodes, visibleLinks, layoutVersion]);

  // Sync 3D Z coordinates & strata planes when in 3D mode
  useEffect(() => {
    if (dimensionMode !== '3d') return;
    const layoutChanged = prevLayout3dModeRef.current !== layout3dMode;
    prevLayout3dModeRef.current = layout3dMode;

    if (visibleNodes.length === 0) {
      zMapRef.current.clear();
      strataPlanesRef.current = [];
      projected3dRef.current = { nodes: [], links: [] };
      hasFitted3DRef.current = false;
      requestDraw();
      return;
    }

    sync3DCoordinates(visibleNodes, visibleLinks, layout3dMode, chapters, maxFloor);

    if ((!hasFitted3DRef.current || layoutChanged) && sizeRef.current.w > 0 && sizeRef.current.h > 0) {
      fitCamera3DToNodes(true, layout3dMode);
    } else {
      requestDraw();
    }
  }, [dimensionMode, layout3dMode, visibleNodes, visibleLinks, chapters, maxFloor, layoutVersion]);

  // Trigger redraw on theme/selection/hover/xray/covenant/dimension change
  useEffect(() => {
    requestDraw();
  }, [
    theme,
    selection,
    hoveredId,
    hoveredKind,
    xrayOverlay,
    lastRecall,
    covenantOverlay,
    covenantLayerData,
    dimensionMode,
    layout3dMode,
  ]);

  // ResizeObserver & On-Demand High-DPI Canvas Renderer (0% idle spin)
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let animTimerId: number | null = null;
    let disposed = false;
    let lastFrameHadVisibleAnim = false;

    const clearAnimTimer = () => {
      if (animTimerId !== null) {
        window.clearTimeout(animTimerId);
        animTimerId = null;
      }
    };

    const scheduleFrame = () => {
      if (disposed || rafId !== 0) return;
      clearAnimTimer();
      rafId = requestAnimationFrame(drawFrame);
    };

    scheduleDrawRef.current = scheduleFrame;

    const updateSize = () => {
      const rect = wrap.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      sizeRef.current = { w, h };
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (w > 0 && h > 0) {
        if (dimensionModeRef.current === '3d') {
          if (!hasFitted3DRef.current && nodesRef.current.length > 0) {
            fitCamera3DToNodes(true);
          }
        } else if (!hasCenteredRef.current && nodesRef.current.length > 0) {
          fitToView();
          hasCenteredRef.current = true;
        } else if (cameraRef.current.x === 0 && cameraRef.current.y === 0) {
          cameraRef.current = { x: w * 0.5, y: h * 0.5, k: 1 };
        }
      }
      needsDrawRef.current = true;
      scheduleFrame();
    };

    const drawFrame = (time: number) => {
      rafId = 0;
      if (disposed) return;

      const { w, h } = sizeRef.current;
      if (w <= 0 || h <= 0) {
        needsDrawRef.current = false;
        return;
      }

      if (!needsDrawRef.current) {
        return;
      }
      needsDrawRef.current = false;

      const pal = getPalette(themeRef.current);
      const spot = spotlightRef.current;
      const sel = selectionRef.current;
      const hov = hoveredRef.current;
      const xray = xrayRef.current;

      if (dimensionModeRef.current === '3d') {
        const anim = focusAnim3dRef.current;
        if (anim) {
          if (anim.startTime < 0) anim.startTime = time;
          const t = clamp((time - anim.startTime) / anim.duration, 0, 1);
          const ease = 1 - (1 - t) * (1 - t) * (1 - t);
          camera3dRef.current = {
            ...camera3dRef.current,
            targetX: anim.fromX + (anim.toX - anim.fromX) * ease,
            targetY: anim.fromY + (anim.toY - anim.fromY) * ease,
            targetZ: anim.fromZ + (anim.toZ - anim.fromZ) * ease,
          };
          if (t < 1) {
            needsDrawRef.current = true;
          } else {
            focusAnim3dRef.current = null;
          }
        }

        const res3d = render3DCanvas(
          ctx,
          w,
          h,
          time,
          pal,
          camera3dRef.current,
          layout3dModeRef.current,
          nodesRef.current,
          linksRef.current,
          zMapRef.current,
          strataPlanesRef.current,
          strataFloorBoundsRef.current,
          spot,
          sel,
          hov,
          xray,
          covenantLayerRef.current,
        );
        projected3dRef.current = {
          nodes: res3d.projectedNodes,
          links: res3d.projectedLinks,
        };

        lastFrameHadVisibleAnim = res3d.hasVisibleAnimation;
        if (needsDrawRef.current) {
          scheduleFrame();
        } else if (res3d.hasVisibleAnimation && document.visibilityState === 'visible') {
          animTimerId = window.setTimeout(() => {
            animTimerId = null;
            if (!disposed && document.visibilityState === 'visible') {
              needsDrawRef.current = true;
              scheduleFrame();
            }
          }, ANIMATION_INTERVAL_MS);
        }
        return;
      }

      const cam = cameraRef.current;

      // 1. Parchment paper base
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, w, h);

      // 2. Parallax pencil dot-grid (fast fillRect)
      const gridStep = Math.max(16, 24 * cam.k);
      const offsetX = ((cam.x % gridStep) + gridStep) % gridStep;
      const offsetY = ((cam.y % gridStep) + gridStep) % gridStep;
      ctx.fillStyle = pal.dot;
      for (let gx = offsetX; gx < w; gx += gridStep) {
        for (let gy = offsetY; gy < h; gy += gridStep) {
          ctx.fillRect(gx, gy, 2, 2);
        }
      }

      // 3. Soft warm manuscript vignette
      const vig = ctx.createRadialGradient(
        w * 0.5,
        h * 0.48,
        Math.min(w, h) * 0.25,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.72,
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, pal.vignette);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);

      // Visible world-space frustum bounds with margin
      const safeK = Math.max(0.1, cam.k);
      const pad = 80 / safeK;
      const viewMinX = -cam.x / safeK - pad;
      const viewMaxX = (w - cam.x) / safeK + pad;
      const viewMinY = -cam.y / safeK - pad;
      const viewMaxY = (h - cam.y) / safeK + pad;
      const isZoomedOutLod = cam.k < 0.6;

      // World space transform
      ctx.save();
      ctx.translate(cam.x, cam.y);
      ctx.scale(cam.k, cam.k);

      const pulse = 0.5 + 0.5 * Math.sin(time * 0.0024);
      let hasVisibleAnimation = false;

      // 4. Draw Edges (with frustum culling & zoom LOD)
      for (const link of linksRef.current) {
        const s = link.source as SimNode;
        const t = link.target as SimNode;
        if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
          continue;
        }

        if (link.isParticipation) {
          if (isZoomedOutLod) continue;
          if (
            Math.max(s.x, t.x) < viewMinX ||
            Math.min(s.x, t.x) > viewMaxX ||
            Math.max(s.y, t.y) < viewMinY ||
            Math.min(s.y, t.y) > viewMaxY
          ) {
            continue;
          }

          const inSpot = !spot || spot.hotEdges.has(link.id);
          const bothXrayActive =
            xray.enabled &&
            xray.sets.activeNodes.has(link.sourceId) &&
            xray.sets.activeNodes.has(link.targetId);

          let alpha = spot ? (inSpot ? 0.7 : 0.06) : 0.32;
          if (xray.enabled) {
            alpha = bothXrayActive ? Math.max(alpha, 0.45) : Math.min(alpha, 0.08);
          }

          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(t.x, t.y);
          ctx.strokeStyle = pal.inkMuted;
          ctx.setLineDash([2.5, 4]);
          ctx.lineWidth = spot && inSpot ? 1.25 : 0.95;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
          continue;
        }

        const curvePad = Math.abs(link.curveOffset);
        if (
          Math.max(s.x, t.x) + curvePad < viewMinX ||
          Math.min(s.x, t.x) - curvePad > viewMaxX ||
          Math.max(s.y, t.y) + curvePad < viewMinY ||
          Math.min(s.y, t.y) - curvePad > viewMaxY
        ) {
          continue;
        }

        const isSelected = sel?.kind === 'edge' && sel.id === link.id;
        const isHovered = hov.kind === 'edge' && hov.id === link.id;
        const isXrayEdge = xray.enabled && xray.sets.activeEdges.has(link.id);
        const inSpot = !spot || spot.hotEdges.has(link.id);

        if (isXrayEdge) {
          hasVisibleAnimation = true;
        }

        let alpha = inSpot ? 0.88 : 0.12;
        if (xray.enabled && !isXrayEdge && !isSelected && !isHovered) {
          alpha = Math.min(alpha, 0.16);
        }
        if (link.isInvalid && !isSelected && !isHovered) {
          alpha *= 0.65;
        }

        const [cx, cy] = computeControlPoint(s.x, s.y, t.x, t.y, link.curveOffset);

        ctx.save();
        ctx.globalAlpha = alpha;

        // X-Ray warm gold ink wash halo
        if (isXrayEdge) {
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.quadraticCurveTo(cx, cy, t.x, t.y);
          ctx.strokeStyle = pal.xrayGlow;
          ctx.lineWidth = 7 + pulse * 2.5;
          ctx.lineCap = 'round';
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.quadraticCurveTo(cx, cy, t.x, t.y);

        if (isXrayEdge) {
          ctx.strokeStyle = pal.xray;
          ctx.lineWidth = 2.4;
        } else if (link.isInvalid) {
          ctx.strokeStyle = pal.invalid;
          ctx.setLineDash([4, 5]);
          ctx.lineWidth = 1.25;
        } else if (link.isTomGap) {
          ctx.strokeStyle = pal.tom;
          ctx.setLineDash([6, 4]);
          ctx.lineWidth = isSelected || isHovered ? 2.4 : 1.75;
        } else if (link.edge?.kind === 'CONTRADICTS') {
          ctx.strokeStyle = pal.event;
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = isSelected || isHovered ? 2.4 : 1.65;
        } else {
          ctx.strokeStyle = isSelected || isHovered ? pal.ink : pal.edgeDefault;
          ctx.lineWidth = isSelected || isHovered ? 2.3 : 1.45;
        }

        ctx.stroke();
        ctx.setLineDash([]);

        // Nib-pen arrowhead positioned at edge of target node
        const arrowT = 0.86;
        const [ax, ay] = quadPoint(s.x, s.y, cx, cy, t.x, t.y, arrowT);
        const dx = t.x - cx;
        const dy = t.y - cy;
        const angle = Math.atan2(dy, dx);
        const arrowLen = isSelected || isXrayEdge ? 8.5 : 7;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(
          ax - arrowLen * Math.cos(angle - Math.PI / 6.5),
          ay - arrowLen * Math.sin(angle - Math.PI / 6.5),
        );
        ctx.lineTo(
          ax - arrowLen * Math.cos(angle + Math.PI / 6.5),
          ay - arrowLen * Math.sin(angle + Math.PI / 6.5),
        );
        ctx.closePath();
        ctx.fillStyle = isXrayEdge
          ? pal.xray
          : link.isInvalid
            ? pal.invalid
            : link.isTomGap
              ? pal.tom
              : pal.edgeDefault;
        ctx.fill();

        // Edge semantic label (zoom LOD skips non-selected/non-hovered labels when cam.k < 0.6)
        const showEdgeLabel = isZoomedOutLod
          ? isSelected || isHovered
          : isSelected ||
            isHovered ||
            isXrayEdge ||
            (spot !== null && spot.hotEdges.has(link.id)) ||
            cam.k >= 1.35;

        if (showEdgeLabel && link.edge?.label) {
          const [lx, ly] = quadPoint(s.x, s.y, cx, cy, t.x, t.y, 0.5);
          const labelText = truncateText(link.edge.label, 18);
          ctx.font = `500 10.5px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif`;
          const tw = ctx.measureText(labelText).width;
          const px = 5;
          const ph = 16;
          ctx.fillStyle = pal.surface;
          ctx.globalAlpha = Math.min(0.95, alpha + 0.12);
          ctx.beginPath();
          ctx.roundRect(lx - tw * 0.5 - px, ly - ph * 0.5, tw + px * 2, ph, 4);
          ctx.fill();
          ctx.strokeStyle = isXrayEdge
            ? pal.xray
            : link.isTomGap
              ? pal.tom
              : pal.invalid;
          ctx.lineWidth = 0.8;
          ctx.stroke();

          ctx.fillStyle = isXrayEdge ? pal.ink : link.isTomGap ? pal.tom : pal.inkMuted;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, lx, ly + 0.5);
        }

        ctx.restore();
      }

      // 4b. Draw Living Covenants & Epistemic Knowledge Arcs (2D Golden/Amber Layer)
      const covLayer = covenantLayerRef.current;
      if (covLayer.enabled && covLayer.arcs.length > 0) {
        const nodeById = new Map<string, SimNode>();
        for (const n of nodesRef.current) {
          nodeById.set(n.id, n);
        }

        for (const arc of covLayer.arcs) {
          const s = nodeById.get(arc.sourceId);
          const t = nodeById.get(arc.targetId);
          if (
            !s ||
            !t ||
            s.x === undefined ||
            s.y === undefined ||
            t.x === undefined ||
            t.y === undefined ||
            s.id === t.id
          ) {
            continue;
          }

          const curvePad = Math.abs(arc.curveOffset) + 16;
          if (
            Math.max(s.x, t.x) + curvePad < viewMinX ||
            Math.min(s.x, t.x) - curvePad > viewMaxX ||
            Math.max(s.y, t.y) + curvePad < viewMinY ||
            Math.min(s.y, t.y) - curvePad > viewMaxY
          ) {
            continue;
          }

          if (arc.isAwaiting) {
            hasVisibleAnimation = true;
          }

          const [cx, cy] = computeControlPoint(s.x, s.y, t.x, t.y, arc.curveOffset);
          const isEndpointFocused =
            (sel !== null &&
              sel.kind !== 'edge' &&
              (sel.id === arc.sourceId || sel.id === arc.targetId)) ||
            (hov.kind === 'node' &&
              (hov.id === arc.sourceId || hov.id === arc.targetId));

          ctx.save();
          ctx.globalAlpha = isEndpointFocused ? 0.98 : 0.88;

          // Warm amber halo wash
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.quadraticCurveTo(cx, cy, t.x, t.y);
          ctx.strokeStyle = pal.covenantGlow;
          ctx.lineWidth = (isEndpointFocused ? 7.5 : 5.5) + (arc.isAwaiting ? pulse * 2.4 : 0);
          ctx.lineCap = 'round';
          ctx.stroke();

          // Primary golden/amber arc by participant cognitive status
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.quadraticCurveTo(cx, cy, t.x, t.y);
          ctx.strokeStyle = pal.covenant;
          if (arc.status === 'originator') {
            ctx.setLineDash([]);
            ctx.lineWidth = isEndpointFocused ? 2.8 : 2.4;
          } else if (arc.status === 'learned') {
            ctx.setLineDash([10, 5]);
            ctx.lineWidth = isEndpointFocused ? 2.5 : 2.15;
          } else {
            ctx.setLineDash([2.5, 4.5]);
            ctx.lineWidth = isEndpointFocused ? 2.3 : 1.95;
          }
          ctx.stroke();
          ctx.setLineDash([]);

          // Golden nib arrow pointing toward participant
          const [ax, ay] = quadPoint(s.x, s.y, cx, cy, t.x, t.y, 0.86);
          const angle = Math.atan2(t.y - cy, t.x - cx);
          const arrowLen = isEndpointFocused ? 8.5 : 7.2;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(
            ax - arrowLen * Math.cos(angle - Math.PI / 6),
            ay - arrowLen * Math.sin(angle - Math.PI / 6),
          );
          ctx.lineTo(
            ax - arrowLen * Math.cos(angle + Math.PI / 6),
            ay - arrowLen * Math.sin(angle + Math.PI / 6),
          );
          ctx.closePath();
          ctx.fillStyle = pal.covenant;
          ctx.fill();

          // Midpoint cognitive status pill when zoomed in or focused
          if (isEndpointFocused || (!isZoomedOutLod && cam.k >= 0.72)) {
            const [lx, ly] = quadPoint(s.x, s.y, cx, cy, t.x, t.y, 0.5);
            const pillText = `${truncateText(arc.title, 9)} · ${COVENANT_KNOWLEDGE_LABELS[arc.status]} @f${arc.acquiredAtFloor}`;
            ctx.font = `600 10px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif`;
            const tw = ctx.measureText(pillText).width;
            const px = 6;
            const ph = 16;
            ctx.fillStyle = pal.covenantPillBg;
            ctx.globalAlpha = 0.94;
            ctx.beginPath();
            ctx.roundRect(lx - tw * 0.5 - px, ly - ph * 0.5, tw + px * 2, ph, 5);
            ctx.fill();
            ctx.strokeStyle = pal.covenant;
            ctx.lineWidth = 0.9;
            ctx.stroke();

            ctx.fillStyle = pal.covenant;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(pillText, lx, ly + 0.5);
          }

          ctx.restore();
        }
      }

      // 5. Draw Nodes (with frustum culling & zoom LOD)
      for (const node of nodesRef.current) {
        if (node.x === undefined || node.y === undefined) continue;

        const nodeMargin = node.radius + 32;
        if (
          node.x + nodeMargin < viewMinX ||
          node.x - nodeMargin > viewMaxX ||
          node.y + nodeMargin < viewMinY ||
          node.y - nodeMargin > viewMaxY
        ) {
          continue;
        }

        const isSelected =
          sel !== null && sel.kind !== 'edge' && sel.id === node.id;
        const isHovered = hov.kind === 'node' && hov.id === node.id;
        const isXraySeed = xray.enabled && xray.sets.seeds.has(node.id);
        const isXrayActive = xray.enabled && xray.sets.activeNodes.has(node.id);

        if (node.hasOpenLoop || isXraySeed || isXrayActive) {
          hasVisibleAnimation = true;
        }

        let alpha = 1;
        if (spot) {
          if (spot.hop1Nodes.has(node.id)) {
            alpha = 1;
          } else if (spot.hop2Nodes.has(node.id)) {
            alpha = 0.55;
          } else {
            alpha = 0.14;
          }
        }
        if (xray.enabled && !isXrayActive && !isXraySeed && !isSelected && !isHovered) {
          alpha = Math.min(alpha, 0.2);
        }

        ctx.save();
        ctx.globalAlpha = alpha;

        // X-Ray warm gold halo
        if (isXraySeed || isXrayActive) {
          const glowR = node.radius + (isXraySeed ? 12 + pulse * 5 : 8 + pulse * 3);
          const grad = ctx.createRadialGradient(
            node.x,
            node.y,
            node.radius * 0.4,
            node.x,
            node.y,
            glowR,
          );
          grad.addColorStop(0, pal.xrayGlow);
          grad.addColorStop(1, 'rgba(212, 148, 36, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(node.x, node.y, glowR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Open loop low-frequency breathing amber dashed halo
        if (node.hasOpenLoop) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius + 7 + pulse * 3.2, 0, Math.PI * 2);
          ctx.strokeStyle = pal.loop;
          ctx.globalAlpha = alpha * (0.45 + pulse * 0.45);
          ctx.lineWidth = 1.8;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.restore();
        }

        // Covenant layer golden ring highlight on participating nodes
        if (covLayer.enabled && covLayer.nodeIds.has(node.id)) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius + 4.5, 0, Math.PI * 2);
          ctx.strokeStyle = pal.covenant;
          ctx.globalAlpha = Math.max(alpha, 0.85);
          ctx.lineWidth = 1.9;
          ctx.stroke();
          ctx.restore();
        }

        if (node.nodeType === 'entity') {
          // Double-ring indigo ink stamp circle
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
          ctx.fillStyle = pal.entityFill;
          ctx.fill();
          ctx.lineWidth = isSelected || isHovered ? 2.6 : 1.9;
          ctx.strokeStyle = isXraySeed ? pal.xray : pal.entity;
          ctx.stroke();

          // Inner archival seal ring
          ctx.beginPath();
          ctx.arc(node.x, node.y, Math.max(4, node.radius - 3.6), 0, Math.PI * 2);
          ctx.lineWidth = 0.85;
          ctx.strokeStyle = pal.entity;
          ctx.globalAlpha = alpha * 0.48;
          ctx.stroke();
          ctx.globalAlpha = alpha;

          // Entity monogram character
          const glyph = node.label.slice(0, 1).toUpperCase();
          ctx.font = `700 ${Math.round(node.radius * 0.68)}px 'Noto Serif SC', Georgia, serif`;
          ctx.fillStyle = pal.entity;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(glyph, node.x, node.y + 0.5);
        } else {
          // Event node: vermilion wax rounded diamond badge
          drawRoundedDiamond(ctx, node.x, node.y, node.radius);
          ctx.fillStyle = pal.eventFill;
          ctx.fill();

          const mod = node.event?.modality ?? 'FACT';
          if (mod === 'BELIEF') {
            ctx.setLineDash([2.5, 2.5]);
          } else if (mod === 'PLAN') {
            ctx.setLineDash([5, 3]);
          }
          ctx.lineWidth = isSelected || isHovered ? 2.5 : mod === 'FACT' ? 2 : 1.5;
          ctx.strokeStyle = isXraySeed ? pal.xray : pal.event;
          ctx.stroke();
          ctx.setLineDash([]);

          if (mod === 'FACT') {
            drawRoundedDiamond(ctx, node.x, node.y, Math.max(4, node.radius - 3.5));
            ctx.lineWidth = 0.75;
            ctx.globalAlpha = alpha * 0.42;
            ctx.strokeStyle = pal.event;
            ctx.stroke();
            ctx.globalAlpha = alpha;
          }

          // Tiny floor mark inside diamond
          ctx.font = `600 9px 'JetBrains Mono', monospace`;
          ctx.fillStyle = pal.event;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(node.sublabel ?? '', node.x, node.y + 0.5);
        }

        // Selection highlight ring
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius + 5, 0, Math.PI * 2);
          ctx.strokeStyle = pal.selectionRing;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        // Locked wax-seal pin indicator
        if (node.locked) {
          const lx = node.x + node.radius * 0.72;
          const ly = node.y - node.radius * 0.72;
          ctx.beginPath();
          ctx.arc(lx, ly, 5.2, 0, Math.PI * 2);
          ctx.fillStyle = pal.loop;
          ctx.fill();
          ctx.strokeStyle = pal.surface;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Node caption below (zoom LOD skips unselected/unhovered captions when cam.k < 0.6)
        const showCaption = isZoomedOutLod
          ? isSelected || isHovered
          : node.nodeType === 'entity' ||
            isSelected ||
            isHovered ||
            isXrayActive ||
            (spot !== null && spot.hop1Nodes.has(node.id)) ||
            cam.k >= 0.85;

        if (showCaption) {
          const caption = truncateText(node.label, node.nodeType === 'entity' ? 14 : 18);
          ctx.font =
            node.nodeType === 'entity'
              ? `600 12px 'Noto Serif SC', 'Songti SC', serif`
              : `500 11px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif`;
          const tw = ctx.measureText(caption).width;
          const ly = node.y + node.radius + 12;

          ctx.fillStyle = pal.bg;
          ctx.globalAlpha = alpha * 0.82;
          ctx.beginPath();
          ctx.roundRect(node.x - tw * 0.5 - 4, ly - 7.5, tw + 8, 15, 4);
          ctx.fill();

          ctx.globalAlpha = alpha;
          ctx.fillStyle = pal.ink;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(caption, node.x, ly);
        }

        ctx.restore();
      }

      ctx.restore();

      lastFrameHadVisibleAnim = hasVisibleAnimation;

      if (needsDrawRef.current) {
        scheduleFrame();
      } else if (hasVisibleAnimation && document.visibilityState === 'visible') {
        // Throttle open-loop pulse / X-Ray halo to ~15fps only while page is visible
        animTimerId = window.setTimeout(() => {
          animTimerId = null;
          if (!disposed && document.visibilityState === 'visible') {
            needsDrawRef.current = true;
            scheduleFrame();
          }
        }, ANIMATION_INTERVAL_MS);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (lastFrameHadVisibleAnim || needsDrawRef.current) {
          needsDrawRef.current = true;
          scheduleFrame();
        }
      } else {
        clearAnimTimer();
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(wrap);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disposed = true;
      scheduleDrawRef.current = () => {};
      clearAnimTimer();
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      ro.disconnect();
    };
  }, []);

  // Coordinate conversions & hit testing
  const screenToWorld = (sx: number, sy: number): [number, number] => {
    const cam = cameraRef.current;
    return [(sx - cam.x) / cam.k, (sy - cam.y) / cam.k];
  };

  const hitTest = (
    sx: number,
    sy: number,
    isTouch = false,
  ): { kind: 'node'; node: SimNode } | { kind: 'edge'; link: SimLink } | null => {
    const [wx, wy] = screenToWorld(sx, sy);
    const useTouchTolerance = isTouch;
    const scaleDiv = Math.max(0.25, cameraRef.current.k);

    // Check nodes topmost first
    const nodePadPx = 5 + (useTouchTolerance ? 12 : 0);
    const nodes = nodesRef.current;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.x === undefined || n.y === undefined) continue;
      const hitR = n.radius + nodePadPx / scaleDiv;
      if (Math.hypot(wx - n.x, wy - n.y) <= hitR) {
        return { kind: 'node', node: n };
      }
    }

    // Check curved explicit edges (participation links are read-only visual threads)
    const edgeThreshold = (8 + (useTouchTolerance ? 10 : 0)) / scaleDiv;
    let bestLink: SimLink | null = null;
    let bestDist = edgeThreshold;
    for (const link of linksRef.current) {
      if (link.isParticipation) continue;
      const s = link.source as SimNode;
      const t = link.target as SimNode;
      if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
        continue;
      }
      const curvePad = Math.abs(link.curveOffset) + bestDist;
      if (
        wx < Math.min(s.x, t.x) - curvePad ||
        wx > Math.max(s.x, t.x) + curvePad ||
        wy < Math.min(s.y, t.y) - curvePad ||
        wy > Math.max(s.y, t.y) + curvePad
      ) {
        continue;
      }
      const [cx, cy] = computeControlPoint(s.x, s.y, t.x, t.y, link.curveOffset);
      let [px, py] = [s.x, s.y];
      for (let step = 1; step <= 10; step++) {
        const [nx, ny] = quadPoint(s.x, s.y, cx, cy, t.x, t.y, step / 10);
        const d = distToSegment(wx, wy, px, py, nx, ny);
        if (d < bestDist) {
          bestDist = d;
          bestLink = link;
        }
        px = nx;
        py = ny;
      }
    }
    if (bestLink) return { kind: 'edge', link: bestLink };
    return null;
  };

  const hitTest3D = (
    sx: number,
    sy: number,
    isTouch = false,
  ): { kind: 'node'; node: SimNode } | { kind: 'edge'; link: SimLink } | null => {
    const snap = projected3dRef.current;
    const nodePadPx = isTouch ? 14 : 5;
    const hitNodeId = hitTestNodes3D(sx, sy, snap.nodes, nodePadPx);
    if (hitNodeId) {
      const found = snap.nodes.find((n) => n.id === hitNodeId);
      if (found) return { kind: 'node', node: found.simNode };
    }
    const edgeThreshold = isTouch ? 16 : 8;
    const hitLinkId = hitTestLinks3D(sx, sy, snap.links, edgeThreshold);
    if (hitLinkId) {
      const found = snap.links.find((l) => l.id === hitLinkId);
      if (found) return { kind: 'edge', link: found.simLink };
    }
    return null;
  };

  // Multi-touch pointer tracking for Pinch-to-Zoom & Centroid Pan
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    lastMidX: number;
    lastMidY: number;
    lastDist: number;
  } | null>(null);

  // Pointer interaction state
  const pointerRef = useRef<{
    mode: 'none' | 'pan' | 'drag-node' | 'pinch' | 'orbit3d' | 'pan3d';
    pointerId: number | null;
    pointerType: string;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
    node: SimNode | null;
    origFx: number | null | undefined;
    origFy: number | null | undefined;
  }>({
    mode: 'none',
    pointerId: null,
    pointerType: 'mouse',
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
    node: null,
    origFx: undefined,
    origFy: undefined,
  });

  const resetPointerState = () => {
    pointerRef.current = {
      mode: 'none',
      pointerId: null,
      pointerType: 'mouse',
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
      moved: false,
      node: null,
      origFx: undefined,
      origFy: undefined,
    };
  };

  const restoreUnmovedDraggedNode = () => {
    const p = pointerRef.current;
    if (p.mode !== 'drag-node' || !p.node) return;
    if (!p.moved) {
      p.node.fx = p.origFx;
      p.node.fy = p.origFy;
      if (p.node.x !== undefined && p.node.y !== undefined) {
        posCacheRef.current.set(p.node.id, {
          x: p.node.x,
          y: p.node.y,
          fx: p.origFx,
          fy: p.origFy,
        });
      }
    } else {
      simRef.current?.alphaTarget(0);
    }
  };

  const initPinchFromActivePointers = () => {
    const pts = Array.from(activePointersRef.current.values());
    if (pts.length < 2) {
      pinchRef.current = null;
      return;
    }
    const [p1, p2] = pts;
    pinchRef.current = {
      lastMidX: (p1.x + p2.x) * 0.5,
      lastMidY: (p1.y + p2.y) * 0.5,
      lastDist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
    };
  };

  const handlePointerDown = (e: PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic or unsupported capture
    }

    activePointersRef.current.set(e.pointerId, { x: sx, y: sy });

    // Second finger landed: switch immediately into multi-touch pinch-to-zoom + centroid pan
    if (activePointersRef.current.size >= 2) {
      focusAnim3dRef.current = null;
      restoreUnmovedDraggedNode();
      setIsDraggingCanvas(false);
      if (hoveredId !== null) {
        setHoveredId(null);
        setHoveredKind(null);
      }
      pointerRef.current = {
        mode: 'pinch',
        pointerId: null,
        pointerType: e.pointerType,
        startX: sx,
        startY: sy,
        lastX: sx,
        lastY: sy,
        moved: true,
        node: null,
        origFx: undefined,
        origFy: undefined,
      };
      initPinchFromActivePointers();
      return;
    }

    if (dimensionModeRef.current === '3d') {
      focusAnim3dRef.current = null;
      const isPanGesture = e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey);
      pointerRef.current = {
        mode: isPanGesture ? 'pan3d' : 'orbit3d',
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: sx,
        startY: sy,
        lastX: sx,
        lastY: sy,
        moved: false,
        node: null,
        origFx: undefined,
        origFy: undefined,
      };
      setIsDraggingCanvas(true);
      return;
    }

    const isTouch = e.pointerType === 'touch';
    const hit = hitTest(sx, sy, isTouch);

    if (hit?.kind === 'node') {
      pointerRef.current = {
        mode: 'drag-node',
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: sx,
        startY: sy,
        lastX: sx,
        lastY: sy,
        moved: false,
        node: hit.node,
        origFx: hit.node.fx,
        origFy: hit.node.fy,
      };
    } else {
      pointerRef.current = {
        mode: 'pan',
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: sx,
        startY: sy,
        lastX: sx,
        lastY: sy,
        moved: false,
        node: null,
        origFx: undefined,
        origFy: undefined,
      };
      setIsDraggingCanvas(true);
    }
  };

  const handlePointerMove = (e: PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: sx, y: sy });
    }

    const p = pointerRef.current;

    if (p.mode === 'pinch' && activePointersRef.current.size >= 2) {
      const pts = Array.from(activePointersRef.current.values());
      const [p1, p2] = pts;
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const prev = pinchRef.current;
      if (prev) {
        userInteractedCameraRef.current = true;
        if (dimensionModeRef.current === '3d') {
          dismiss3dHint();
          const dx = midX - prev.lastMidX;
          const dy = midY - prev.lastMidY;
          let nextCam = panCamera3D(camera3dRef.current, dx, dy);
          nextCam = zoomCamera3D(nextCam, prev.lastDist / dist);
          camera3dRef.current = nextCam;
          requestDraw();
        } else {
          const cam = cameraRef.current;
          const scaleFactor = dist / prev.lastDist;
          const nextK = Math.max(0.25, Math.min(3.2, cam.k * scaleFactor));
          const ratio = nextK / cam.k;
          cameraRef.current = {
            x: midX - (prev.lastMidX - cam.x) * ratio,
            y: midY - (prev.lastMidY - cam.y) * ratio,
            k: nextK,
          };
          requestDraw();
        }
      }
      pinchRef.current = { lastMidX: midX, lastMidY: midY, lastDist: dist };
      return;
    }

    if ((p.mode === 'orbit3d' || p.mode === 'pan3d') && p.pointerId === e.pointerId) {
      const dx = sx - p.lastX;
      const dy = sy - p.lastY;
      const threshold = p.pointerType === 'touch' ? 6 : 4;
      if (!p.moved) {
        if (Math.hypot(sx - p.startX, sy - p.startY) <= threshold) {
          return;
        }
        p.moved = true;
        userInteractedCameraRef.current = true;
        dismiss3dHint();
      }
      camera3dRef.current =
        p.mode === 'orbit3d'
          ? orbitCamera3D(camera3dRef.current, dx, dy)
          : panCamera3D(camera3dRef.current, dx, dy);
      p.lastX = sx;
      p.lastY = sy;
      requestDraw();
      return;
    }

    if (p.mode === 'drag-node' && p.node && p.pointerId === e.pointerId) {
      const dragThreshold = p.pointerType === 'touch' ? 6 : 4;
      if (!p.moved) {
        if (Math.hypot(sx - p.startX, sy - p.startY) <= dragThreshold) {
          return;
        }
        p.moved = true;
      }
      cancelPrewarmRef.current?.();
      cancelPrewarmRef.current = null;
      const [wx, wy] = screenToWorld(sx, sy);
      p.node.fx = wx;
      p.node.fy = wy;
      p.node.x = wx;
      p.node.y = wy;
      posCacheRef.current.set(p.node.id, { x: wx, y: wy, fx: wx, fy: wy });
      simRef.current?.alphaMin(0.001).alphaTarget(0.18).restart();
      requestDraw();
      return;
    }

    if (p.mode === 'pan' && p.pointerId === e.pointerId) {
      const dx = sx - p.lastX;
      const dy = sy - p.lastY;
      const panThreshold = p.pointerType === 'touch' ? 6 : 4;
      if (Math.hypot(sx - p.startX, sy - p.startY) > panThreshold) {
        p.moved = true;
        userInteractedCameraRef.current = true;
      }
      cameraRef.current.x += dx;
      cameraRef.current.y += dy;
      p.lastX = sx;
      p.lastY = sy;
      requestDraw();
      return;
    }

    // Hover detection (skip touch to prevent sticky hover spotlight)
    if (e.pointerType === 'touch') return;
    const hit = dimensionModeRef.current === '3d' ? hitTest3D(sx, sy, false) : hitTest(sx, sy, false);
    if (hit?.kind === 'node') {
      if (hoveredId !== hit.node.id || hoveredKind !== 'node') {
        setHoveredId(hit.node.id);
        setHoveredKind('node');
      }
    } else if (hit?.kind === 'edge') {
      if (hoveredId !== hit.link.id || hoveredKind !== 'edge') {
        setHoveredId(hit.link.id);
        setHoveredKind('edge');
      }
    } else if (hoveredId !== null) {
      setHoveredId(null);
      setHoveredKind(null);
    }
  };

  const handlePointerUp = (e: PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const p = pointerRef.current;

    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    activePointersRef.current.delete(e.pointerId);

    // Smoothly handle finger release during pinch without jumping
    if (p.mode === 'pinch') {
      if (activePointersRef.current.size >= 2) {
        initPinchFromActivePointers();
        return;
      }
      pinchRef.current = null;
      if (activePointersRef.current.size === 1) {
        const [remId, remPos] = Array.from(activePointersRef.current.entries())[0];
        pointerRef.current = {
          mode: dimensionModeRef.current === '3d' ? 'orbit3d' : 'pan',
          pointerId: remId,
          pointerType: e.pointerType,
          startX: remPos.x,
          startY: remPos.y,
          lastX: remPos.x,
          lastY: remPos.y,
          moved: true,
          node: null,
          origFx: undefined,
          origFy: undefined,
        };
        setIsDraggingCanvas(true);
        return;
      }
      setIsDraggingCanvas(false);
      resetPointerState();
      return;
    }

    if (p.pointerId !== null && p.pointerId !== e.pointerId) {
      return;
    }

    const isTouch = e.pointerType === 'touch';

    if (p.mode === 'orbit3d' || p.mode === 'pan3d') {
      setIsDraggingCanvas(false);
      if (!p.moved && p.mode === 'orbit3d') {
        const hit = hitTest3D(sx, sy, isTouch);
        if (hit?.kind === 'node') {
          onSelect({ kind: hit.node.nodeType, id: hit.node.id });
        } else if (hit?.kind === 'edge') {
          onSelect({ kind: 'edge', id: hit.link.id });
        } else {
          onSelect(null);
        }
      }
      resetPointerState();
      return;
    }

    if (p.mode === 'drag-node') {
      if (p.moved) {
        simRef.current?.alphaTarget(0);
      } else if (p.node) {
        p.node.fx = p.origFx;
        p.node.fy = p.origFy;
        if (p.node.x !== undefined && p.node.y !== undefined) {
          posCacheRef.current.set(p.node.id, {
            x: p.node.x,
            y: p.node.y,
            fx: p.origFx,
            fy: p.origFy,
          });
        }
        onSelect({ kind: p.node.nodeType, id: p.node.id });
      }
    } else if (p.mode === 'pan') {
      setIsDraggingCanvas(false);
      if (!p.moved) {
        const hit = hitTest(sx, sy, isTouch);
        if (hit?.kind === 'edge') {
          onSelect({ kind: 'edge', id: hit.link.id });
        } else if (!hit) {
          onSelect(null);
        }
      }
    }

    resetPointerState();
  };

  const handlePointerCancel = (e: PointerEvent) => {
    const canvas = canvasRef.current;
    const p = pointerRef.current;

    if (canvas && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    activePointersRef.current.delete(e.pointerId);

    if (p.mode === 'pinch') {
      if (activePointersRef.current.size >= 2) {
        initPinchFromActivePointers();
        return;
      }
      pinchRef.current = null;
      if (activePointersRef.current.size === 1) {
        const [remId, remPos] = Array.from(activePointersRef.current.entries())[0];
        pointerRef.current = {
          mode: dimensionModeRef.current === '3d' ? 'orbit3d' : 'pan',
          pointerId: remId,
          pointerType: e.pointerType,
          startX: remPos.x,
          startY: remPos.y,
          lastX: remPos.x,
          lastY: remPos.y,
          moved: true,
          node: null,
          origFx: undefined,
          origFy: undefined,
        };
        setIsDraggingCanvas(true);
        return;
      }
      setIsDraggingCanvas(false);
      resetPointerState();
      return;
    }

    if (p.pointerId !== null && p.pointerId !== e.pointerId) {
      return;
    }

    if (p.mode === 'orbit3d' || p.mode === 'pan3d') {
      setIsDraggingCanvas(false);
      resetPointerState();
      return;
    }

    if (p.mode === 'drag-node' && p.node) {
      p.node.fx = p.origFx;
      p.node.fy = p.origFy;
      if (p.node.x !== undefined && p.node.y !== undefined) {
        posCacheRef.current.set(p.node.id, {
          x: p.node.x,
          y: p.node.y,
          fx: p.origFx,
          fy: p.origFy,
        });
      }
      if (p.moved) {
        simRef.current?.alphaTarget(0);
      }
      requestDraw();
    } else if (p.mode === 'pan') {
      setIsDraggingCanvas(false);
    }

    resetPointerState();
  };

  const handleLostPointerCapture = (e: PointerEvent) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    handlePointerCancel(e);
  };

  const handleDoubleClick = (e: MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (dimensionModeRef.current === '3d') {
      const hit = hitTest3D(sx, sy, false);
      if (hit?.kind === 'node' && hit.node.x !== undefined && hit.node.y !== undefined) {
        const tz = zMapRef.current.get(hit.node.id) ?? 0;
        focusOn3DPoint(hit.node.x, hit.node.y, tz);
        onSelect({ kind: hit.node.nodeType, id: hit.node.id });
      } else {
        fitToView();
      }
      return;
    }
    const hit = hitTest(sx, sy);
    if (hit?.kind === 'node' && hit.node.x !== undefined && hit.node.y !== undefined) {
      focusOnWorldPoint(hit.node.x, hit.node.y, Math.max(cameraRef.current.k, 1.3));
      onSelect({ kind: hit.node.nodeType, id: hit.node.id });
    } else {
      fitToView();
    }
  };

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    userInteractedCameraRef.current = true;
    if (dimensionModeRef.current === '3d') {
      focusAnim3dRef.current = null;
      dismiss3dHint();
      const factor = e.deltaY < 0 ? 0.89 : 1.12;
      camera3dRef.current = zoomCamera3D(camera3dRef.current, factor);
      requestDraw();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const cam = cameraRef.current;
    const zoomFactor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextK = Math.max(0.25, Math.min(3.2, cam.k * zoomFactor));
    const ratio = nextK / cam.k;
    cameraRef.current = {
      x: sx - (sx - cam.x) * ratio,
      y: sy - (sy - cam.y) * ratio,
      k: nextK,
    };
    requestDraw();
  };

  const handleResetLayout = () => {
    userInteractedCameraRef.current = false;
    posCacheRef.current.clear();
    zMapRef.current.clear();
    strataPlanesRef.current = [];
    focusAnim3dRef.current = null;
    hasPrewarmedRef.current = false;
    hasCenteredRef.current = false;
    hasFitted3DRef.current = false;
    for (const n of nodesRef.current) {
      n.fx = null;
      n.fy = null;
    }
    setLayoutVersion((v) => v + 1);
  };

  const isEmptyGraph = !graph || (graph.entities.size === 0 && graph.events.size === 0);
  const showViewModeBar =
    !isEmptyGraph && (viewMeta.totalGraphNodes > AUTO_FOCUS_THRESHOLD || viewMode !== 'auto');
  const showAllModePerfWarning =
    viewMeta.activeMode === 'all' && visibleNodes.length > ALL_VIEW_WARN_THRESHOLD;
  const activeFilterCount =
    (searchQuery.trim().length > 0 ? 1 : 0) +
    (!showEntities ? 1 : 0) +
    (!showEvents ? 1 : 0) +
    (!showInvalidEdges ? 1 : 0) +
    (edgeFilter !== 'all' ? 1 : 0) +
    (entityKindFilter !== 'all' ? 1 : 0) +
    (viewMode !== 'auto' ? 1 : 0);
  const hasActiveFilters = activeFilterCount > 0;

  const resetAllFilters = () => {
    setShowEntities(true);
    setShowEvents(true);
    setShowInvalidEdges(true);
    setEdgeFilter('all');
    setEntityKindFilter('all');
    setSearchQuery('');
    handleChangeViewMode('auto');
  };

  const VIEW_MODE_OPTIONS: Array<{
    id: Exclude<GraphViewMode, 'auto'>;
    label: string;
    title: string;
  }> = [
    {
      id: 'focused',
      label: '聚焦近40楼',
      title: '保留全部未闭合伏笔、最近 40 楼事件及核心实体',
    },
    {
      id: 'entities',
      label: '仅实体骨架',
      title: '仅显示实体节点及实体间关系，隐藏事件节点',
    },
    {
      id: 'ego',
      label: '局部邻域',
      title: '围绕当前选中节点或边展开 1~2 跳局部邻域',
    },
    {
      id: 'all',
      label: '全部视图',
      title: '显示当前筛选条件下的全部实体与事件节点',
    },
  ];

  return (
    <div class="mg-canvas-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        class={`mg-canvas ${isDraggingCanvas ? 'mg-canvas--grabbing' : hoveredId ? 'mg-canvas--pointer' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onDblClick={handleDoubleClick}
        onWheel={handleWheel}
        onContextMenu={(e) => {
          if (dimensionModeRef.current === '3d') {
            e.preventDefault();
          }
        }}
      />

      {/* Top-Left Compact Archival Legend & Collapsible Filter Popover (Desktop) + Mobile Capsule */}
      <div class="mg-atlas-top-left">
        <div class="mg-atlas-desktop-top-row">
          <div class="mg-atlas-legend">
            <span class="mg-legend-item">
              <span class="mg-legend-dot" style={{ background: 'var(--mg-entity)' }} />
              实体 <strong class="mg-mono">{stats.entities}</strong>
            </span>
            <span class="mg-legend-item">
              <span class="mg-legend-diamond" style={{ background: 'var(--mg-event)' }} />
              事件 <strong class="mg-mono">{stats.events}</strong>
            </span>
            <span class="mg-legend-item">
              <span class="mg-legend-dot" style={{ background: 'var(--mg-tom)' }} />
              认知关系
            </span>
            <span class="mg-legend-item">
              <span class="mg-legend-dot" style={{ background: 'var(--mg-loop)' }} />
              未决伏笔
            </span>
            {covenantOverlay && (
              <span
                class="mg-legend-item"
                title="实线=原缔结者 · 长虚线=后续习得 · 点线=疑虑/误解（随时间轴动态演进）"
              >
                <span class="mg-legend-covenant-line" />
                默契认知层 <strong class="mg-mono">{covenantLayerData.arcs.length}</strong>
              </span>
            )}
          </div>

          <button
            type="button"
            class={`mg-atlas-filter-trigger ${showFilters || hasActiveFilters ? 'mg-atlas-filter-trigger--active' : ''}`}
            aria-expanded={showFilters}
            title="展开或收起星图搜索与筛选面板"
            onClick={() => setShowFilters((v) => !v)}
          >
            <Filter size={13} />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span class="mg-atlas-filter-count mg-mono">{activeFilterCount}</span>
            )}
            {viewMeta.isAutoFocused && activeFilterCount === 0 && (
              <span class="mg-atlas-filter-focus-tag mg-mono">
                {visibleNodes.length}/{viewMeta.totalGraphNodes}
              </span>
            )}
          </button>
        </div>

        {/* Desktop Expandable Compact Filter Popover */}
        {showFilters && (
          <div class="mg-atlas-desktop-popover" role="region" aria-label="星图筛选与视图模式">
            <div class="mg-row-between">
              <div class="mg-row" style={{ gap: '6px' }}>
                <span class="mg-label">图谱筛选</span>
                {showViewModeBar && (
                  <span class="mg-badge mg-mono">
                    {visibleNodes.length}/{viewMeta.totalGraphNodes}
                  </span>
                )}
              </div>
              <div class="mg-row" style={{ gap: '4px' }}>
                {hasActiveFilters && (
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    onClick={resetAllFilters}
                  >
                    重置筛选
                  </button>
                )}
                <button
                  type="button"
                  class="mg-icon-btn mg-atlas-popover-close"
                  aria-label="收起筛选弹层"
                  onClick={() => setShowFilters(false)}
                >
                  <X size={13} />
                </button>
              </div>
            </div>

            <div class="mg-search-box">
              <Search size={13} class="mg-search-icon" />
              <input
                type="text"
                class="mg-input mg-search-input"
                placeholder="检索人物、事件、原话…"
                value={searchQuery}
                onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-carto-row">
              {VIEW_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  class={`mg-chip ${viewMeta.requestedMode === opt.id ? 'mg-chip--active' : ''}`}
                  title={opt.title}
                  onClick={() => handleChangeViewMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {viewMeta.egoFallback && (
              <span class="mg-atlas-view-warn">未选中节点，已自动回退聚焦视图</span>
            )}
            {showAllModePerfWarning && (
              <span class="mg-atlas-view-warn">
                节点较多（{visibleNodes.length}），建议切回聚焦或实体骨架
              </span>
            )}

            <div class="mg-carto-row">
              <button
                type="button"
                class={`mg-chip ${showEntities ? 'mg-chip--active' : ''}`}
                onClick={() => setShowEntities((v) => !v)}
              >
                实体节点
              </button>
              <button
                type="button"
                class={`mg-chip ${showEvents ? 'mg-chip--event-active' : ''}`}
                onClick={() => setShowEvents((v) => !v)}
              >
                事件节点
              </button>
              <button
                type="button"
                class={`mg-chip ${showInvalidEdges ? 'mg-chip--active' : ''}`}
                onClick={() => setShowInvalidEdges((v) => !v)}
                title="显示已失效的历史状态边（虚线）"
              >
                {showInvalidEdges ? <Eye size={11} /> : <EyeOff size={11} />}
                历史失效边 ({stats.invalidEdges})
              </button>
            </div>

            <div class="mg-carto-row">
              {(['all', 'causal', 'tom', 'state'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  class={`mg-chip ${
                    edgeFilter === kind
                      ? kind === 'tom'
                        ? 'mg-chip--tom-active'
                        : 'mg-chip--active'
                      : ''
                  }`}
                  onClick={() => setEdgeFilter(kind)}
                >
                  {kind === 'all'
                    ? '全部边'
                    : kind === 'causal'
                      ? '因果/伏笔'
                      : kind === 'tom'
                        ? '认知关系'
                        : '状态演化'}
                </button>
              ))}
            </div>

            {showEntities && (
              <div class="mg-carto-row">
                <button
                  type="button"
                  class={`mg-chip ${entityKindFilter === 'all' ? 'mg-chip--active' : ''}`}
                  onClick={() => setEntityKindFilter('all')}
                >
                  全部实体类
                </button>
                {(Object.keys(ENTITY_KIND_LABELS) as EntityKind[]).map((ek) => (
                  <button
                    key={ek}
                    type="button"
                    class={`mg-chip ${entityKindFilter === ek ? 'mg-chip--active' : ''}`}
                    onClick={() => setEntityKindFilter(ek)}
                  >
                    {ENTITY_KIND_LABELS[ek]}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Mobile Top-Left Compact Search & Filter Pill + Popover (<= 768px) */}
        <div class="mg-atlas-mobile-filter-wrap">
          <div class="mg-atlas-mobile-top-row">
            <button
              type="button"
              class={`mg-atlas-mobile-pill ${mobileFilterOpen || hasActiveFilters ? 'mg-atlas-mobile-pill--active' : ''}`}
              aria-expanded={mobileFilterOpen}
              onClick={() => setMobileFilterOpen((v) => !v)}
            >
              <Filter size={13} />
              <span>筛选</span>
              {activeFilterCount > 0 ? (
                <span class="mg-atlas-filter-count mg-mono">{activeFilterCount}</span>
              ) : (
                <span class="mg-mono mg-atlas-mobile-pill-stat">
                  {stats.entities + stats.events}
                </span>
              )}
            </button>

            {dimensionMode === '3d' && !mobileFilterOpen && (
              <div
                class="mg-3d-submode mg-atlas-3d-mobile-pill"
                role="group"
                aria-label="3D 空间布局模式"
                title="单指旋转 · 双指缩放/平移 · 双击聚焦"
              >
                <button
                  type="button"
                  class={`mg-3d-submode-btn ${layout3dMode === 'strata' ? 'mg-3d-submode-btn--active' : ''}`}
                  onClick={() => handleChangeLayout3dMode('strata')}
                >
                  <Layers size={11} />
                  时间地层
                </button>
                <button
                  type="button"
                  class={`mg-3d-submode-btn ${layout3dMode === 'cloud' ? 'mg-3d-submode-btn--active' : ''}`}
                  onClick={() => handleChangeLayout3dMode('cloud')}
                >
                  <Orbit size={11} />
                  自由星云
                </button>
              </div>
            )}
          </div>

          {mobileFilterOpen && (
            <div class="mg-atlas-mobile-popover">
              <div class="mg-row-between">
                <div class="mg-row" style={{ gap: '8px', fontSize: '11.5px', color: 'var(--mg-ink-secondary)' }}>
                  <span class="mg-legend-item">
                    <span class="mg-legend-dot" style={{ background: 'var(--mg-entity)' }} />
                    实体 <strong class="mg-mono">{stats.entities}</strong>
                  </span>
                  <span class="mg-legend-item">
                    <span class="mg-legend-diamond" style={{ background: 'var(--mg-event)' }} />
                    事件 <strong class="mg-mono">{stats.events}</strong>
                  </span>
                  <span class="mg-hint mg-mono">边 {stats.edges}</span>
                </div>
                <button
                  type="button"
                  class="mg-icon-btn mg-atlas-popover-close"
                  aria-label="收起筛选浮层"
                  onClick={() => setMobileFilterOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>

              <div class="mg-search-box">
                <Search size={14} class="mg-search-icon" />
                <input
                  type="text"
                  class="mg-input mg-search-input"
                  placeholder="检索人物、事件、原话…"
                  value={searchQuery}
                  onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
                />
              </div>

              <div class="mg-carto-row">
                {VIEW_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    class={`mg-chip ${viewMeta.requestedMode === opt.id ? 'mg-chip--active' : ''}`}
                    title={opt.title}
                    onClick={() => handleChangeViewMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div class="mg-carto-row">
                <button
                  type="button"
                  class={`mg-chip ${showEntities ? 'mg-chip--active' : ''}`}
                  onClick={() => setShowEntities((v) => !v)}
                >
                  实体
                </button>
                <button
                  type="button"
                  class={`mg-chip ${showEvents ? 'mg-chip--event-active' : ''}`}
                  onClick={() => setShowEvents((v) => !v)}
                >
                  事件
                </button>
                <button
                  type="button"
                  class={`mg-chip ${showInvalidEdges ? 'mg-chip--active' : ''}`}
                  onClick={() => setShowInvalidEdges((v) => !v)}
                >
                  {showInvalidEdges ? <Eye size={11} /> : <EyeOff size={11} />}
                  失效边 ({stats.invalidEdges})
                </button>
              </div>

              <div class="mg-carto-row">
                {(['all', 'causal', 'tom', 'state'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    class={`mg-chip ${
                      edgeFilter === kind
                        ? kind === 'tom'
                          ? 'mg-chip--tom-active'
                          : 'mg-chip--active'
                        : ''
                    }`}
                    onClick={() => setEdgeFilter(kind)}
                  >
                    {kind === 'all'
                      ? '全部边'
                      : kind === 'causal'
                        ? '因果/伏笔'
                        : kind === 'tom'
                          ? '认知关系'
                          : '状态演化'}
                  </button>
                ))}
              </div>

              {showEntities && (
                <div class="mg-carto-row">
                  <button
                    type="button"
                    class={`mg-chip ${entityKindFilter === 'all' ? 'mg-chip--active' : ''}`}
                    onClick={() => setEntityKindFilter('all')}
                  >
                    全部类
                  </button>
                  {(Object.keys(ENTITY_KIND_LABELS) as EntityKind[]).map((ek) => (
                    <button
                      key={ek}
                      type="button"
                      class={`mg-chip ${entityKindFilter === ek ? 'mg-chip--active' : ''}`}
                      onClick={() => setEntityKindFilter(ek)}
                    >
                      {ENTITY_KIND_LABELS[ek]}
                    </button>
                  ))}
                </div>
              )}

              <div class="mg-row-between" style={{ paddingTop: '2px' }}>
                <button
                  type="button"
                  class="mg-btn mg-btn--xs"
                  onClick={() => {
                    handleResetLayout();
                    setMobileFilterOpen(false);
                  }}
                >
                  <RotateCcw size={12} />
                  重排布局
                </button>
                <button
                  type="button"
                  class="mg-btn mg-btn--xs mg-btn--ghost"
                  onClick={resetAllFilters}
                >
                  重置筛选
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Top-Right 2D/3D Mode Toggle & Recall X-Ray Overlay Toggle (Desktop) */}
      <div class="mg-atlas-top-right">
        <div class="mg-atlas-top-right-row">
          <div class="mg-dim-toggle" role="group" aria-label="视图维度切换">
            <button
              type="button"
              class={`mg-dim-btn ${dimensionMode === '2d' ? 'mg-dim-btn--active' : ''}`}
              aria-pressed={dimensionMode === '2d'}
              title="2D 平面图谱"
              onClick={() => handleChangeDimensionMode('2d')}
            >
              2D
            </button>
            <button
              type="button"
              class={`mg-dim-btn ${dimensionMode === '3d' ? 'mg-dim-btn--active' : ''}`}
              aria-pressed={dimensionMode === '3d'}
              title="3D 透视图谱（时间地层 / 自由星云）"
              onClick={() => handleChangeDimensionMode('3d')}
            >
              3D
            </button>
          </div>

          <button
            type="button"
            class={`mg-btn mg-btn--sm ${covenantOverlay ? 'mg-btn--covenant' : ''}`}
            disabled={activeCovenantCount === 0 && !covenantOverlay}
            aria-pressed={covenantOverlay}
            title={
              activeCovenantCount > 0
                ? '在画布上叠加私人默契弧线（实线=原缔结 · 长虚线=习得 · 点线=疑虑/误解，联动底部时间轴）'
                : '当前对话尚无有效私人默契，请先在事件检查器或「默契与舞台」缔结'
            }
            onClick={() => setCovenantOverlay((v) => !v)}
          >
            <KeyRound size={14} />
            默契与认知层{covenantOverlay ? ' · 已开启' : ''}
          </button>

          <button
            type="button"
            class={`mg-btn mg-btn--sm ${xrayOverlay ? 'mg-btn--xray' : ''}`}
            disabled={!lastRecall}
            title={
              lastRecall
                ? '高亮上次召回命中的节点与关联路径'
                : '请先在「召回透视」或对话发送后生成一次召回快照'
            }
            onClick={onToggleXray}
          >
            <Zap size={14} />
            召回 X 光{xrayOverlay ? ' · 已开启' : ''}
          </button>
        </div>

        {dimensionMode === '3d' && (
          <>
            <div
              class="mg-atlas-3d-bar"
              role="region"
              aria-label="3D 空间布局与视角控制"
              title="左键旋转 · 右键/Shift 平移 · 滚轮缩放 · 双击聚焦"
            >
              <div class="mg-3d-submode" role="group" aria-label="3D 布局模式">
                <button
                  type="button"
                  class={`mg-3d-submode-btn ${layout3dMode === 'strata' ? 'mg-3d-submode-btn--active' : ''}`}
                  aria-pressed={layout3dMode === 'strata'}
                  title="2.5D 时间地层：沿楼层与章节纵向展开时间深度"
                  onClick={() => handleChangeLayout3dMode('strata')}
                >
                  <Layers size={12} />
                  时间地层
                </button>
                <button
                  type="button"
                  class={`mg-3d-submode-btn ${layout3dMode === 'cloud' ? 'mg-3d-submode-btn--active' : ''}`}
                  aria-pressed={layout3dMode === 'cloud'}
                  title="自由星云：按连接引力与排斥力展开 3D 空间分布"
                  onClick={() => handleChangeLayout3dMode('cloud')}
                >
                  <Orbit size={12} />
                  自由星云
                </button>
              </div>
              <button
                type="button"
                class="mg-3d-reset-btn"
                title="重置 3D 视角并居中适配全部节点"
                aria-label="重置 3D 视角并居中适配"
                onClick={() => fitToView()}
              >
                <Crosshair size={12} />
              </button>
            </div>

            {show3dHint && (
              <div class="mg-atlas-3d-hint">
                左键旋转 · 右键/Shift 平移 · 滚轮缩放 · 双击聚焦
              </div>
            )}
          </>
        )}
      </div>

      {/* Top-Right Compact Vertical Micro-Capsule Rail (Mobile <= 768px) */}
      <div class="mg-atlas-mobile-rail" aria-label="星图快捷缩放与透视工具">
        <div class="mg-mobile-dim-toggle" role="group" aria-label="视图维度切换">
          <button
            type="button"
            class={`mg-mobile-rail-dim-btn ${dimensionMode === '2d' ? 'mg-mobile-rail-dim-btn--active' : ''}`}
            aria-pressed={dimensionMode === '2d'}
            aria-label="切换至 2D 星图"
            onClick={() => handleChangeDimensionMode('2d')}
          >
            2D
          </button>
          <button
            type="button"
            class={`mg-mobile-rail-dim-btn ${dimensionMode === '3d' ? 'mg-mobile-rail-dim-btn--active' : ''}`}
            aria-pressed={dimensionMode === '3d'}
            aria-label="切换至 3D 星图"
            onClick={() => handleChangeDimensionMode('3d')}
          >
            3D
          </button>
        </div>
        <div class="mg-mobile-rail-sep" />
        <button
          type="button"
          class={`mg-mobile-rail-btn ${covenantOverlay ? 'mg-mobile-rail-btn--covenant' : ''}`}
          disabled={activeCovenantCount === 0 && !covenantOverlay}
          title={
            activeCovenantCount > 0
              ? '切换默契与认知层弧线叠加'
              : '当前尚无有效私人默契'
          }
          aria-label="切换默契与认知层"
          onClick={() => setCovenantOverlay((v) => !v)}
        >
          <KeyRound size={15} />
        </button>
        <button
          type="button"
          class={`mg-mobile-rail-btn ${xrayOverlay ? 'mg-mobile-rail-btn--xray' : ''}`}
          disabled={!lastRecall}
          title={lastRecall ? '切换召回 X 光高亮' : '暂无召回快照'}
          aria-label="切换召回 X 光高亮"
          onClick={onToggleXray}
        >
          <Zap size={15} />
        </button>
        <div class="mg-mobile-rail-sep" />
        <button
          type="button"
          class="mg-mobile-rail-btn"
          title="放大星图"
          aria-label="放大星图"
          onClick={() => zoomBy(1.25)}
        >
          <Plus size={16} />
        </button>
        <button
          type="button"
          class="mg-mobile-rail-btn"
          title="缩小星图"
          aria-label="缩小星图"
          onClick={() => zoomBy(0.8)}
        >
          <Minus size={16} />
        </button>
        <div class="mg-mobile-rail-sep" />
        <button
          type="button"
          class="mg-mobile-rail-btn"
          title={dimensionMode === '3d' ? '重置 3D 视角并居中适配' : '居中适配全部节点'}
          aria-label={dimensionMode === '3d' ? '重置 3D 视角并居中适配' : '居中适配全部节点'}
          onClick={() => fitToView()}
        >
          <Crosshair size={15} />
        </button>
      </div>

      {/* Bottom-Left Compact Canvas Fit & Relayout Controls (Desktop) */}
      <div class="mg-carto-bar">
        <div class="mg-carto-panel mg-carto-panel--compact">
          <div class="mg-row" style={{ gap: '6px' }}>
            <button
              type="button"
              class="mg-icon-btn"
              title={dimensionMode === '3d' ? '重置 3D 视角并居中适配全部节点' : '居中适配全部节点'}
              onClick={() => fitToView()}
            >
              <Crosshair size={14} />
            </button>
            <button
              type="button"
              class="mg-icon-btn"
              title="释放固定节点并重新排版"
              onClick={handleResetLayout}
            >
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* Archival Empty State Card */}
      {isEmptyGraph && (
        <div class="mg-empty-folio">
          <div class="mg-empty-card">
            <div class="mg-empty-emblem">
              <Compass size={26} />
            </div>
            <h3 class="mg-empty-title">尚无记忆数据</h3>
            <p class="mg-empty-desc">
              {!hasExtractPreset
                ? '请先在「通用 → 模型与渠道」配置一个副模型渠道，再开始抽取对话记忆。'
                : hasChronicleFloors
                  ? '副模型渠道已就绪，点击下方按钮即可开始抽取。'
                  : '请先在 SillyTavern 中打开一段对话，再回来开始抽取。'}
            </p>
            <div class="mg-empty-actions">
              {!hasExtractPreset ? (
                <button
                  type="button"
                  class="mg-btn mg-btn--accent"
                  onClick={onGoConfigure}
                >
                  <Settings size={14} />
                  配置模型渠道
                </button>
              ) : (
                <button
                  type="button"
                  class="mg-btn mg-btn--accent"
                  disabled={!hasChronicleFloors || isExtracting}
                  onClick={onExtractLatest}
                >
                  <Sparkles size={14} />
                  {isExtracting ? '抽取中…' : '开始抽取'}
                </button>
              )}
              <button
                type="button"
                class="mg-btn"
                onClick={onGoRules ?? onGoConfigure}
              >
                查看记忆规则
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Empty Filter Feedback when graph exists but filter hid everything */}
      {!isEmptyGraph && visibleNodes.length === 0 && (
        <div class="mg-empty-folio">
          <div class="mg-empty-card" style={{ maxWidth: '360px', padding: '20px 22px' }}>
            <h4 class="mg-empty-title" style={{ fontSize: '15.5px' }}>
              当前时间切面或筛选条件下无匹配节点
            </h4>
            <p class="mg-empty-desc" style={{ marginBottom: '14px', fontSize: '12.5px' }}>
              尝试拖动底部时间轴，或清空左下角的筛选条件。
            </p>
            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={resetAllFilters}
            >
              清空筛选条件
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
