"use client";

// Add type declaration for global mouse position
declare global {
  interface Window {
    mouseX: number;
    mouseY: number;
  }
}

import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  Suspense,
  memo,
} from "react";
import dynamic from "next/dynamic";
import CurvedConnections from "../components/connections/CurvedConnections";
import BrutalistNode from "../components/nodes/BrutalistNode";
import { SearchResult } from "./SearchBox";
import { TechNode, IndependentInnovation } from "@/types/tech-node";
import { FilterState } from "@/types/filters";
import { cacheManager, CACHE_VERSION } from "@/utils/cache";
import { TechTreeDetails, linkDetailsKey } from "@/utils/techTreeData";
import { formatRecognition } from "@/app/utils/recognition";
// Import useSearchParams
import { useSearchParams } from 'next/navigation';
import { DebugOverlay } from "@/app/components/utils/DebugOverlay";
import IntroBox from "@/app/components/utils/IntroBox";
import { 
  TechTreeLink, 
  TechTreeMinimapNode, 
  TechTreeVisibleElements 
} from "@/types/techTreeTypes";
import {
  escapeRegExp,
  cleanLocationForTooltip,
  validateImageUrl,
  fetchWithRetry
} from './utils/helpers';
import {
  performanceMarks,
  memoEffectiveness
} from './utils/performance';
import { useRouter } from 'next/navigation';
import { Info } from 'lucide-react';
import { usePinchZoom } from "../hooks/usePinchZoom";

// Timeline scale boundaries
const YEAR_INDUSTRIAL = 1750;
const YEAR_EARLY_MODERN = 1500;
const YEAR_ANTIQUITY_AND_MEDIEVAL = -400;
const YEAR_IRON_AGE = -1000;
const YEAR_COPPER_AND_BRONZE_AGE = -5000;
const YEAR_NEOLITHIC = -10000;
const YEAR_UPPER_PALEOLITHIC = -50000;
const YEAR_MIDDLE_PALEOLITHIC = -100000;

// Define fixed timeline boundaries for early rendering
const TIMELINE_MIN_YEAR = -3300000;
const DEFAULT_TIMELINE_MAX_YEAR = 2026;

// Define a screen width threshold for small screens
const SMALL_SCREEN_WIDTH_THRESHOLD = 640;

// Timeline intervals for each period
const INTERVAL_INDUSTRIAL = 1;
const INTERVAL_EARLY_MODERN = 5;
const INTERVAL_ANTIQUITY_AND_MEDIEVAL = 20;
const INTERVAL_IRON_AGE = 50;
const INTERVAL_COPPER_AND_BRONZE_AGE = 100;
const INTERVAL_NEOLITHIC = 500;
const INTERVAL_UPPER_PALEOLITHIC = 1000;
const INTERVAL_MIDDLE_PALEOLITHIC = 5000;
const INTERVAL_EARLY_PALEOLITHIC = 100000;

// Core layout constants
const NODE_WIDTH = 160;
const VERTICAL_SPACING = 50;
const YEAR_WIDTH = 240;
const PADDING = 120;
const INFO_BOX_HEIGHT = 500;
const TIMELINE_HEIGHT = 48;
const MIN_TREE_ZOOM = 0.1;
const MAX_TREE_ZOOM = 1;
const DESKTOP_ZOOM_STEP = 0.1;
const MAX_NODE_VIEWPORT_BUFFER = 500;
const MAX_STRICT_VIEWPORT_BUFFER = 40;
const MAX_CONNECTION_VIEWPORT_BUFFER = 700;

// Search result limits
const MAX_SEARCH_RESULTS = 30;

// Pointer travel (px) before a press on the canvas counts as a drag rather
// than a click.
const DRAG_THRESHOLD_PX = 4;

// 2. Lazy load non-critical components
const TechTreeMinimap = dynamic(() => import("./Minimap"), {
  ssr: false,
  loading: () => (
    <div className="fixed bottom-4 right-4 bg-white/80 border border-black p-2">
      Loading map...
    </div>
  ),
});

const DynamicSearchBox = dynamic(
  () => import("./SearchBox").then((mod) => ({ default: mod.SearchBox })),
  {
    ssr: false,
    loading: () => null,
  }
);

const DynamicFilterBox = dynamic(
  () => import("./FilterBox").then((mod) => ({ default: mod.FilterBox })),
  {
    ssr: false,
    loading: () => null,
  }
);

function getTimelineSegment(year: number) {
  if (year >= YEAR_INDUSTRIAL) return year;
  if (year >= YEAR_EARLY_MODERN)
    return Math.floor(year / INTERVAL_EARLY_MODERN) * INTERVAL_EARLY_MODERN;
  if (year >= YEAR_ANTIQUITY_AND_MEDIEVAL)
    return Math.floor(year / INTERVAL_ANTIQUITY_AND_MEDIEVAL) * INTERVAL_ANTIQUITY_AND_MEDIEVAL;
  if (year >= YEAR_IRON_AGE)
    return (
      Math.floor(year / INTERVAL_IRON_AGE) * INTERVAL_IRON_AGE
    );
  if (year >= YEAR_COPPER_AND_BRONZE_AGE)
    return (
      Math.floor(year / INTERVAL_COPPER_AND_BRONZE_AGE) * INTERVAL_COPPER_AND_BRONZE_AGE
    );
  if (year >= YEAR_NEOLITHIC)
    return Math.floor(year / INTERVAL_NEOLITHIC) * INTERVAL_NEOLITHIC;
  if (year >= YEAR_UPPER_PALEOLITHIC)
    return (
      Math.floor(year / INTERVAL_UPPER_PALEOLITHIC) * INTERVAL_UPPER_PALEOLITHIC
    );
  if (year >= YEAR_MIDDLE_PALEOLITHIC)
    return (
      Math.floor(year / INTERVAL_MIDDLE_PALEOLITHIC) *
      INTERVAL_MIDDLE_PALEOLITHIC
    );
  return (
    Math.floor(year / INTERVAL_EARLY_PALEOLITHIC) * INTERVAL_EARLY_PALEOLITHIC
  );
}

function getTimelineYears(minYear: number, maxYear: number): number[] {
  const years: number[] = [];
  let current = getTimelineSegment(minYear);

  while (current <= maxYear) {
    years.push(current);

    if (current >= YEAR_INDUSTRIAL) current += INTERVAL_INDUSTRIAL;
    else if (current >= YEAR_EARLY_MODERN) current += INTERVAL_EARLY_MODERN;
    else if (current >= YEAR_ANTIQUITY_AND_MEDIEVAL) current += INTERVAL_ANTIQUITY_AND_MEDIEVAL;
    else if (current >= YEAR_IRON_AGE)
      current += INTERVAL_IRON_AGE;
    else if (current >= YEAR_COPPER_AND_BRONZE_AGE)
      current += INTERVAL_COPPER_AND_BRONZE_AGE;
    else if (current >= YEAR_NEOLITHIC) current += INTERVAL_NEOLITHIC;
    else if (current >= YEAR_UPPER_PALEOLITHIC)
      current += INTERVAL_UPPER_PALEOLITHIC;
    else if (current >= YEAR_MIDDLE_PALEOLITHIC)
      current += INTERVAL_MIDDLE_PALEOLITHIC;
    else current += INTERVAL_EARLY_PALEOLITHIC;
  }

  return years;
}

function calculateXPosition(
  year: number,
  minYear: number,
  PADDING: number,
  YEAR_WIDTH: number
) {
  const alignedYear = getTimelineSegment(year);
  const alignedMinYear = getTimelineSegment(minYear);

  let spaces = 0;
  let current = alignedMinYear;

  while (current < alignedYear) {
    if (current >= YEAR_INDUSTRIAL) current += INTERVAL_INDUSTRIAL;
    else if (current >= YEAR_EARLY_MODERN) current += INTERVAL_EARLY_MODERN;
    else if (current >= YEAR_ANTIQUITY_AND_MEDIEVAL) current += INTERVAL_ANTIQUITY_AND_MEDIEVAL;
    else if (current >= YEAR_IRON_AGE)
      current += INTERVAL_IRON_AGE;
    else if (current >= YEAR_COPPER_AND_BRONZE_AGE)
      current += INTERVAL_COPPER_AND_BRONZE_AGE;
    else if (current >= YEAR_NEOLITHIC) current += INTERVAL_NEOLITHIC;
    else if (current >= YEAR_UPPER_PALEOLITHIC)
      current += INTERVAL_UPPER_PALEOLITHIC;
    else if (current >= YEAR_MIDDLE_PALEOLITHIC)
      current += INTERVAL_MIDDLE_PALEOLITHIC;
    else current += INTERVAL_EARLY_PALEOLITHIC;
    spaces += 1;
  }

  return PADDING + spaces * YEAR_WIDTH;
}

// Deterministic seeded random function
function seededRandom(str: string) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  // Create a decimal between 0 and 1 using the hash
  return (Math.abs(hash) % 1000) / 1000;
}

export function TechTreeViewer() {
  // Get search params
  const searchParams = useSearchParams();
  const router = useRouter();

  // Client-side initialization
  const [isClient, setIsClient] = useState(false);
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  // Touchscreen laptops report touch points too, but their trackpad pinch
  // arrives as Ctrl+wheel and they still want the desktop zoom controls.
  const [hasFinePointer, setHasFinePointer] = useState(false);
  useEffect(() => {
    setIsClient(true);
    setIsTouchDevice("ontouchstart" in window || navigator.maxTouchPoints > 0);
    setHasFinePointer(window.matchMedia("(any-pointer: fine)").matches);
  }, []);

  // Add state for drag navigation
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [dragStartScroll, setDragStartScroll] = useState({ left: 0, top: 0 });
  const wasDragging = useRef(false);
  const isPinchingRef = useRef(false);
  const zoomLevelRef = useRef(1);

  // Add mouse event handlers for drag navigation
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (isPinchingRef.current) return;
    // Only start drag if left mouse button is pressed
    if (e.button !== 0) return;

    // Don't initiate drag when clicking inside a tooltip (allow text selection)
    const target = e.target as HTMLElement;
    if (target.closest('.node-tooltip')) return;

    wasDragging.current = false;

    // Prevent text selection and node interaction
    e.preventDefault();
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';
    
    setIsDragging(true);
    setDragStart({ x: e.clientX, y: e.clientY });
    setDragStartScroll({
      left: horizontalScrollContainerRef.current?.scrollLeft || 0,
      top: horizontalScrollContainerRef.current?.scrollTop || 0
    });
  }, []);

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isDragging || !horizontalScrollContainerRef.current) return;

    const dx = dragStart.x - e.clientX;
    const dy = dragStart.y - e.clientY;

    // A pixel or two of jitter during a click isn't a drag; counting it as one
    // made the click handler below swallow clicks on nodes.
    if (!wasDragging.current && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    wasDragging.current = true;

    // Prevent any interactions while dragging
    e.preventDefault();

    horizontalScrollContainerRef.current.scrollLeft = dragStartScroll.left + dx;
    horizontalScrollContainerRef.current.scrollTop = dragStartScroll.top + dy;
  }, [isDragging, dragStart, dragStartScroll]);

  const handleMouseUp = useCallback(() => {
    // Restore normal selection and cursor
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    setIsDragging(false);
    // The click that follows this mouseup is swallowed below. If the drag ended
    // outside the window no click follows, so clear the flag once this event
    // has finished dispatching or it would swallow the next real click.
    if (wasDragging.current) {
      setTimeout(() => {
        wasDragging.current = false;
      }, 0);
    }
  }, []);

  // Add effect to handle mouse events
  useEffect(() => {
    if (isClient) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      
      // Add click handler to prevent node selection after drag
      const handleClick = (e: MouseEvent) => {
        if (wasDragging.current) {
          e.preventDefault();
          e.stopPropagation();
          wasDragging.current = false;
        }
      };
      
      document.addEventListener('click', handleClick, true);
      
      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        document.removeEventListener('click', handleClick, true);
        // Clean up styles in case component unmounts during drag
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
      };
    }
  }, [isClient, handleMouseMove, handleMouseUp]);

  const [isLoading, setIsLoading] = useState(true);
  const [showDebugOverlay, setShowDebugOverlay] = useState(true);
  const [hoveredNode, setHoveredNode] = useState<TechNode | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredLinkIndex, setHoveredLinkIndex] = useState<number | null>(null);
  const [containerDimensions, setContainerDimensions] = useState({
    width: 0,
    height: 0,
  });
  const [data, setData] = useState<{ nodes: TechNode[]; links: TechTreeLink[] }>({
    nodes: [],
    links: [],
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedLinkIndex, setSelectedLinkIndex] = useState<number | null>(null);
  const [selectedLinkKey, setSelectedLinkKey] = useState<string | null>(null);
  const [totalHeight, setTotalHeight] = useState(1000);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [filters, setFilters] = useState<FilterState>({
    fields: new Set(),
    subfields: new Set(),
    countries: new Set(),
    cities: new Set(),
    recognition: new Set(),
  });
  const [highlightedAncestors, setHighlightedAncestors] = useState<Set<string>>(new Set());
  const [highlightedDescendants, setHighlightedDescendants] = useState<Set<string>>(new Set());
  const currentNodesRef = useRef<TechNode[]>([]);
  const [isMobile, setIsMobile] = useState(false);
  const horizontalScrollContainerRef = useRef<HTMLDivElement>(null);
  const treeShellRef = useRef<HTMLDivElement>(null);
  const scrollBoundsRef = useRef<HTMLDivElement>(null);
  const scaleWrapperRef = useRef<HTMLDivElement>(null);
  // Add settings menu state
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [connectionMode, setConnectionMode] = useState<'all' | 'optimized' | 'minimal'>(() => {
    // Initialize from localStorage if available, otherwise default to 'optimized'
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('techTreeConnectionMode');
      return (saved as 'all' | 'optimized' | 'minimal') || 'optimized';
    }
    return 'optimized';
  });
  // Bumped by "Reset visible connections" to force a recalculation that drops sticky connections
  const [connectionResetToken, setConnectionResetToken] = useState(0);
  // True while the tree is animating a scroll we started (jumping to a node,
  // a year, the start). Sticky connections are skipped meanwhile, since the
  // user never saw the areas the animation sweeps through, and dropped once it
  // settles, so the destination looks as it would after an instant jump.
  const programmaticScrollRef = useRef(false);
  const programmaticScrollTimerRef = useRef<NodeJS.Timeout | null>(null);
  const programmaticScrollMovedRef = useRef(false);
  const programmaticScrollTargetRef = useRef<{ left: number; top: number } | null>(null);
  const resetVisibleConnectionsRef = useRef<() => void>(() => {});
  const [showImages, setShowImages] = useState(() => {
    // Initialize from localStorage if available, otherwise default to true
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('techTreeShowImages');
      return saved !== null ? saved === 'true' : true;
    }
    return true;
  });
  const settingsControlsRef = useRef<HTMLDivElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  // Only navigates when there is a node param to drop: every router.replace is
  // a soft navigation that hands out a new searchParams object.
  const clearSelectedNodeUrl = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('node') && !params.has('initialNodeId')) return;
    router.replace('/', { scroll: false });
  }, [router]);

  // Add effect to save display options to localStorage when they change
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('techTreeConnectionMode', connectionMode);
      localStorage.setItem('techTreeShowImages', showImages.toString());
    }
  }, [connectionMode, showImages]);

  // Add click-outside handler for settings menu
  useEffect(() => {
    if (!showSettingsMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        settingsControlsRef.current &&
        !settingsControlsRef.current.contains(event.target as Node)
      ) {
        setShowSettingsMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSettingsMenu]);

  // Add scroll prevention for settings button
  useEffect(() => {
    const settingsButton = document.querySelector('.settings-button');
    if (!settingsButton) return;

    const preventScroll = (e: Event) => {
      e.preventDefault();
    };

    settingsButton.addEventListener('wheel', preventScroll, { passive: false });
    settingsButton.addEventListener('touchmove', preventScroll, { passive: false });

    return () => {
      settingsButton.removeEventListener('wheel', preventScroll);
      settingsButton.removeEventListener('touchmove', preventScroll);
    };
  }, []);

  // Refs for search and filter box containers to manage wheel events
  const searchBoxContainerRef = useRef<HTMLDivElement>(null);
  const filterBoxContainerRef = useRef<HTMLDivElement>(null);

  // Add ref for the jump button
  const jumpButtonRef = useRef<HTMLButtonElement>(null);

  // Add state for visible viewport
  const [visibleViewport, setVisibleViewport] = useState({
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  });
  // Create a deferred version of the viewport for stable calculations
  const [deferredViewportState, setDeferredViewport] = useState({
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  });

  // Add cache refs for ancestors and descendants
  const descendantsCache = useRef<Map<string, Set<string>>>(new Map());
  const ancestorsCache = useRef<Map<string, Set<string>>>(new Map());

  const minNodeYear = useMemo(() => {
    if (!data.nodes.length) return null;
    let min = Infinity;
    for (const node of data.nodes) {
      if (node.year < min) min = node.year;
    }
    return min;
  }, [data.nodes]);

  // calculateXPosition walks the timeline interval by interval (~550 iterations
  // from the earliest year), and getXPosition is called once per node per
  // render — including once per node for the minimap. Cache by year: there are
  // only a few thousand distinct years, and the answer only moves when the
  // earliest year does.
  const xPositionCacheRef = useRef<Map<number, number>>(new Map());
  const xPositionCacheKeyRef = useRef<number | null>(minNodeYear);
  if (xPositionCacheKeyRef.current !== minNodeYear) {
    xPositionCacheKeyRef.current = minNodeYear;
    xPositionCacheRef.current = new Map();
  }

  const getXPosition = useCallback(
    (year: number) => {
      // Return 0 if data isn't loaded yet to avoid errors
      if (minNodeYear === null) return 0;
      const cache = xPositionCacheRef.current;
      const cached = cache.get(year);
      if (cached !== undefined) return cached;
      const x = calculateXPosition(year, minNodeYear, PADDING, YEAR_WIDTH);
      cache.set(year, x);
      return x;
    },
    [minNodeYear]
  );

  const calculateNodePositions = useCallback(
    (nodes: TechNode[]): TechNode[] => {
      if (!nodes.length) return [];

      function estimateNodeHeight(node: TechNode): number {
        // Base heights for fixed elements
        const IMAGE_HEIGHT = 80; // Image container
        const PADDING = 24; // Total vertical padding
        const BORDERS = 2; // Top + bottom borders

        let height = IMAGE_HEIGHT + PADDING + BORDERS;

        // Title height (assuming ~15 chars per line at current width)
        const titleLines = Math.ceil(node.title.length / 15);
        height += titleLines * 24; // Line height for title text

        // Subtitle if present
        if (node.subtitle) {
          const subtitleLines = Math.ceil(node.subtitle.length / 20);
          height += subtitleLines * 16; // Smaller line height for subtitle
        }

        // Year display badge
        height += 28; // Fixed height for year container

        // Field tags (assuming 2 tags per line)
        const fieldLines = Math.ceil(node.fields.length / 2);
        height += fieldLines * 24;

        return height;
      }

      const minYear = Math.min(...nodes.map((n) => n.year));
      const sortedNodes = [...nodes].sort((a, b) => a.year - b.year);
      const positionedNodes: TechNode[] = [];
      const yearGroups = new Map();

      // Ensure minimum distance from top of viewport
      const ABSOLUTE_MIN_Y = 100;

      // Define fixed vertical bands (pixels from top)
      const VERTICAL_BANDS: Record<string, number> = {
        Food: Math.max(100, ABSOLUTE_MIN_Y),
        Agriculture: Math.max(150, ABSOLUTE_MIN_Y),
        Biology: Math.max(200, ABSOLUTE_MIN_Y),
        Medicine: Math.max(250, ABSOLUTE_MIN_Y),
        Sanitation: 300,
        Physics: 400,
        Chemistry: 450,
        Cooling: 500,
        Astronomy: 550,
        Meteorology: 600,
        Optics: 650,
        Electricity: 700,
        Electronics: 750,
        Energy: 800,
        Lighting: 850,
        Construction: 900,
        Mining: 950,
        Metallurgy: 1000,
        Manufacturing: 1050,
        Textiles: 1100,
        Hydraulics: 1150,
        Transportation: 1200,
        Flying: 1250,
        Sailing: 1300,
        Diving: 1350,
        Space: 1400,
        Geography: 1450,
        Mathematics: 1500,
        Measurement: 1550,
        Timekeeping: 1600,
        Computing: 1650,
        Commerce: 1700,
        Safety: 1750,
        Security: 1800,
        Weaponry: 1850,
        Communication: 1900,
        "Visual media": 1950,
        Recreation: 2000,
        Music: 2050,
        Misc: 2100,
      };

      // Group nodes by year
      sortedNodes.forEach((node) => {
        const alignedYear = getTimelineSegment(node.year);
        if (!yearGroups.has(alignedYear)) {
          yearGroups.set(alignedYear, []);
        }
        yearGroups.get(alignedYear).push(node);
      });

      yearGroups.forEach((nodesInYear, year) => {
        const x = calculateXPosition(year, minYear, PADDING, YEAR_WIDTH);
        const MIN_VERTICAL_GAP = VERTICAL_SPACING;

        // Sort nodes by their primary field's band (lowest band = top)
        nodesInYear.sort((a: TechNode, b: TechNode) => {
          const aPos = a.fields?.[0]
            ? VERTICAL_BANDS[a.fields[0]] || 1200
            : 1200;
          const bPos = b.fields?.[0]
            ? VERTICAL_BANDS[b.fields[0]] || 1200
            : 1200;
          return aPos - bPos;
        });

        // Stack nodes from the top band position, no overlap
        let currentY: number | null = null;
        const nodeYs: number[] = [];
        const nodeHeights: number[] = [];
        // First, stack deterministically
        nodesInYear.forEach((node: TechNode, idx: number) => {
          const nodeHeight = estimateNodeHeight(node);
          let basePosition;
          if (node.title.toLowerCase() === "stone tool") {
            basePosition = INFO_BOX_HEIGHT;
          } else {
            basePosition = Math.max(
              ABSOLUTE_MIN_Y,
              (node.fields?.[0] ? VERTICAL_BANDS[node.fields[0]] || 1200 : 1200)
            );
          }
          let y;
          if (currentY === null) {
            y = basePosition;
          } else {
            y = Math.max(currentY + MIN_VERTICAL_GAP, basePosition);
          }
          nodeYs.push(y);
          nodeHeights.push(nodeHeight);
          currentY = y + nodeHeight;
        });
        // Then, apply safe jitter
        nodesInYear.forEach((node: TechNode, idx: number) => {
          let y = nodeYs[idx];
          const nodeHeight = nodeHeights[idx];
          // Use a larger jitter for more visible effect
          const desiredJitter = 20;
          const rand = seededRandom(node.id);
          let jitter = -desiredJitter + rand * (2 * desiredJitter);
          // Clamp jitter so it doesn't cause overlap
          if (idx > 0) {
            const prevY = nodeYs[idx - 1];
            const prevHeight = nodeHeights[idx - 1];
            const minY = prevY + prevHeight + MIN_VERTICAL_GAP;
            if (y + jitter < minY) {
              jitter = minY - y;
            }
          }
          if (idx < nodesInYear.length - 1) {
            const nextY = nodeYs[idx + 1];
            const maxY = nextY - MIN_VERTICAL_GAP - nodeHeight;
            if (y + jitter > maxY) {
              jitter = maxY - y;
            }
          }
          y += jitter;
          positionedNodes.push({
            ...node,
            x,
            y,
          });
        });
      });

      const maxY = Math.max(
        ...positionedNodes.map(
          (node) => (node.y ?? 0) + estimateNodeHeight(node)
        )
      );
      setTotalHeight(maxY + 100); // With buffer of 100 px for tooltips

      return positionedNodes;
    }, []);

  // The animation counts as over once the container reaches the target (or
  // the browser reports scrollend), plus a beat for the throttled viewport
  // update to land, so the destination is computed without sticky
  // connections. If the target is never reached (another scroll interrupted
  // it), it ends after a longer lull in scroll events. A plain "no scroll
  // event for a moment" check isn't enough: one slow render mid-animation can
  // outlast it.
  const PROGRAMMATIC_SCROLL_SETTLE_MS = 150;
  const PROGRAMMATIC_SCROLL_STALL_MS = 1000;
  const finishProgrammaticScroll = useCallback(() => {
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
      programmaticScrollTimerRef.current = null;
    }
    if (!programmaticScrollRef.current) return;
    programmaticScrollRef.current = false;
    programmaticScrollTargetRef.current = null;
    // If the target was already in view nothing moved, and the connections
    // on screen are ones the user has seen; leave them be.
    if (programmaticScrollMovedRef.current) resetVisibleConnectionsRef.current();
  }, []);

  const armProgrammaticScrollSettle = useCallback(
    (delay: number) => {
      if (programmaticScrollTimerRef.current) {
        clearTimeout(programmaticScrollTimerRef.current);
      }
      programmaticScrollTimerRef.current = setTimeout(finishProgrammaticScroll, delay);
    },
    [finishProgrammaticScroll]
  );

  // Smooth-scroll the tree to a position of our choosing (as opposed to the
  // user panning there). See programmaticScrollRef.
  const smoothScrollTree = useCallback(
    (options: { left?: number; top?: number }) => {
      const container = horizontalScrollContainerRef.current;
      if (!container) return;
      const clamp = (value: number, max: number) => Math.min(Math.max(0, value), Math.max(0, max));
      programmaticScrollTargetRef.current = {
        left: clamp(options.left ?? container.scrollLeft, container.scrollWidth - container.clientWidth),
        top: clamp(options.top ?? container.scrollTop, container.scrollHeight - container.clientHeight),
      };
      programmaticScrollRef.current = true;
      programmaticScrollMovedRef.current = false;
      armProgrammaticScrollSettle(PROGRAMMATIC_SCROLL_STALL_MS);
      container.scrollTo({ ...options, behavior: 'smooth' });
    },
    [armProgrammaticScrollSettle]
  );

  // Add resetView function
  const resetView = useCallback(() => {
    smoothScrollTree({ left: 0, top: 0 });
    if (searchParams.get('node') || searchParams.get('initialNodeId')) {
      router.replace('/', { scroll: false });
    }
  }, [searchParams, router, smoothScrollTree]);

  // EFFECTS

  // Set once data straight from the API (not the localStorage copy) is in
  // place, so a deep link to a node the cached copy predates can wait for it.
  const [hasFreshData, setHasFreshData] = useState(false);
  const [loadError, setLoadError] = useState(false);
  // Tooltip-only fields (dates' fine print, locations, sources, link notes),
  // loaded after first paint from /api/inventions/details. Kept apart from
  // `data` so their arrival doesn't invalidate everything derived from it.
  const [techDetails, setTechDetails] = useState<TechTreeDetails | null>(null);

  // 3. Optimize initial data fetching
  useEffect(() => {
    let isMounted = true;

    const applyData = (payload: { nodes?: TechNode[]; links?: TechTreeLink[] }) => {
      const validatedNodes = payload.nodes?.map((node: TechNode) => ({
        ...node,
        // Always kept: BrutalistNode decides whether to show it, so turning
        // images on after loading with them off still finds the URL.
        image: validateImageUrl(node.image)
      })) || [];

      const positionedNodes = calculateNodePositions(validatedNodes);

      setData({
        nodes: positionedNodes,
        links: payload.links || []
      });
      currentNodesRef.current = positionedNodes;
    };

    const fetchJson = async (url: string) => {
      const response = await fetchWithRetry(url, 3, 1000);
      return response.json();
    };

    // The slim payload (~150KB compressed) is everything the tree needs to
    // draw; the details (~240KB) are only read by tooltips, so they're
    // requested once the tree is up rather than holding up first paint.
    const loadData = async () => {
      try {
        // In development, always fetch fresh data
        if (process.env.NODE_ENV === 'development') {
          const freshData = await fetchJson("/api/inventions/slim");
          if (!isMounted) return;
          applyData(freshData);
          setHasFreshData(true);
          setIsLoading(false);

          const freshDetails = await fetchJson("/api/inventions/details");
          if (isMounted) setTechDetails(freshDetails);
          return;
        }

        // In production, render the cached copy straight away, then revalidate
        // it: the cache lives for a day, and without this returning visitors
        // didn't see techs added since their last visit.
        const cachedData = await cacheManager.get();
        const cached = cachedData?.data;
        if (cached && isMounted) {
          applyData(cached);
          if (cached.details) setTechDetails(cached.details);
          setIsLoading(false);
        }

        const freshData = await fetchJson("/api/inventions/slim");
        if (!isMounted) return;

        const cachedSlim = cached && { nodes: cached.nodes, links: cached.links };
        if (!cachedSlim || JSON.stringify(cachedSlim) !== JSON.stringify(freshData)) {
          applyData(freshData);
        }
        setHasFreshData(true);
        setIsLoading(false);

        const freshDetails = await fetchJson("/api/inventions/details");
        if (!isMounted) return;

        if (!cached?.details || JSON.stringify(cached.details) !== JSON.stringify(freshDetails)) {
          setTechDetails(freshDetails);
        }
        await cacheManager.set({
          version: CACHE_VERSION,
          timestamp: Date.now(),
          data: { ...freshData, details: freshDetails }
        });
      } catch (error: unknown) {
        console.error('Error loading data:', error);
        // A stale copy on screen beats an error; only report when there's
        // nothing to show.
        if (isMounted && currentNodesRef.current.length === 0) {
          setLoadError(true);
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    };

    loadData();

    return () => {
      isMounted = false;
    };
    // Runs once: calculateNodePositions is stable, and refetching on any
    // other change would re-lay out the whole tree.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Make sure containerDimensions are initialized with window size
  useEffect(() => {
    const updateContainerDimensions = () => {
      setContainerDimensions({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };

    // Set initial dimensions
    updateContainerDimensions();

    // Set up listener for resize
    window.addEventListener('resize', updateContainerDimensions);

    return () => {
      window.removeEventListener('resize', updateContainerDimensions);
    };
  }, []);

  // Initialize viewport properly on first load and component mount
  useEffect(() => {
    const { documentElement, body } = document;
    const previousHtmlOverflow = documentElement.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    const previousHtmlOverscroll = documentElement.style.overscrollBehavior;
    const previousBodyOverscroll = body.style.overscrollBehavior;
    const previousScrollRestoration = window.history.scrollRestoration;

    documentElement.style.overflow = "hidden";
    body.style.overflow = "hidden";
    documentElement.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    window.history.scrollRestoration = "manual";
    window.scrollTo(0, 0);

    return () => {
      documentElement.style.overflow = previousHtmlOverflow;
      body.style.overflow = previousBodyOverflow;
      documentElement.style.overscrollBehavior = previousHtmlOverscroll;
      body.style.overscrollBehavior = previousBodyOverscroll;
      window.history.scrollRestoration = previousScrollRestoration;
    };
  }, []);

  useEffect(() => {
    if (containerDimensions.width > 0 && containerDimensions.height > 0) {
      // Initialize with proper dimensions
      const initialViewport = {
        left: 0,
        right: containerDimensions.width,
        top: 0,
        bottom: containerDimensions.height,
      };
      
      setVisibleViewport(initialViewport);
      setDeferredViewport(initialViewport);
    }
  }, [containerDimensions]);

  // Add logging to handleViewportChange (minimap click handler)
  const handleViewportChange = useCallback(
    (newScrollLeft: number, newScrollTop: number) => {
      // Our main container handles both horizontal and vertical scrolling
      // So we need to apply both coordinates to the same container
      if (horizontalScrollContainerRef.current) {
        const zoom = zoomLevelRef.current;
        horizontalScrollContainerRef.current.scrollTo({
          left: newScrollLeft * zoom,
          top: newScrollTop * zoom,
          behavior: "instant",
        });
      }
    },
    []
  );

  // Add handler for clicks outside nodes
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      
      // Check for tooltip elements more specifically
      const isTooltip = 
        !!target.closest(".fixed") || 
        !!target.closest(".bg-white") || 
        target.tagName === 'BUTTON' || 
        !!target.closest('button');
      
      const isInteractive = 
        !!target.closest(".tech-node") ||
        !!target.closest(".node-tooltip") ||
        !!target.closest(".connection") ||
        !!target.closest(".minimap") ||
        isTooltip;
      
      if (!isInteractive) {
        setSelectedNodeId(null);
        setSelectedLinkIndex(null);
        setSelectedLinkKey(null);
        setHoveredNode(null);
        setHoveredNodeId(null);
        setHoveredLinkIndex(null);
        // Keep the same Set when already empty so a background click with
        // nothing selected doesn't re-render the tree.
        setHighlightedAncestors((prev) => (prev.size ? new Set() : prev));
        setHighlightedDescendants((prev) => (prev.size ? new Set() : prev));
        clearSelectedNodeUrl();
      }
    };

    // On click rather than mousedown, so pressing the background to start a
    // drag-pan keeps the selection; clicks that end a drag are swallowed by
    // the capture-phase handler above and never reach this one.
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [clearSelectedNodeUrl]);

  const handleNodeClick = useCallback(
    (title: string, isFromTooltip: boolean = false) => {
      performanceMarks.start('nodeClick');

      const node = data.nodes.find((n) => n.title === title);
      if (!node) return;

      // If clicking the same node, just deselect it
      if (selectedNodeId === node.id) {
        setSelectedNodeId(null);
        // Explicitly clear hover state on deselect
        setHoveredNode(null);
        setHoveredNodeId(null);
        // Clear highlights as well
        setHighlightedAncestors(new Set());
        setHighlightedDescendants(new Set());
        // Clear URL param on deselect
        clearSelectedNodeUrl();
        performanceMarks.end('nodeClick');
        performanceMarks.log('nodeClick');
        return;
      }

      // Update selection state FIRST, before scrolling
      // This ensures the node is selected before any scrolling happens
      setSelectedNodeId(node.id);
      setSelectedLinkIndex(null);
      setSelectedLinkKey(null);
      setHoveredLinkIndex(null);
      setHighlightedAncestors(new Set());
      setHighlightedDescendants(new Set());

      // Update URL with selected node for deep linking
      router.replace(`/?node=${node.id}`, { scroll: false });

      // If mobile, explicitly set hover state to show tooltip immediately
      if (isMobile) {
        setHoveredNode(node);
        setHoveredNodeId(node.id);
      }

      const zoom = zoomLevelRef.current;
      const xPosition = getXPosition(node.year) * zoom;
      const horizontalPosition = xPosition - (window.innerWidth / 2);
      const yPosition = (node.y ?? 0) * zoom;
      const verticalPosition = yPosition - containerDimensions.height / 2 + 150;

      // Start scrolling AFTER selection state is updated
      smoothScrollTree({
        left: Math.max(0, horizontalPosition),
        top: Math.max(0, verticalPosition),
      });

      performanceMarks.end('nodeClick');
      performanceMarks.log('nodeClick');
    },
    [clearSelectedNodeUrl, data.nodes, selectedNodeId, getXPosition, containerDimensions.height, isMobile, router, smoothScrollTree]
  );
  // For callbacks handed to memoized children, which must stay stable but
  // still act on the current selection.
  const handleNodeClickRef = useRef(handleNodeClick);
  handleNodeClickRef.current = handleNodeClick;

  const handleJumpToNearest = useCallback(() => {
    if (!data.nodes.length || !horizontalScrollContainerRef.current || !containerDimensions.width || !containerDimensions.height) return;

    const zoom = zoomLevelRef.current;
    const { scrollLeft, scrollTop } = horizontalScrollContainerRef.current;
    const viewportCenterX = scrollLeft / zoom + containerDimensions.width / (2 * zoom);
    const viewportCenterY = scrollTop / zoom + containerDimensions.height / (2 * zoom);

    let nearestNode: TechNode | null = null;
    let minDistanceSq = Infinity;

    data.nodes.forEach((node: TechNode) => {
      if (node.y === undefined) return; // y is essential for positioning

      const nodeX = getXPosition(node.year); // x is derived via getXPosition
      const distanceSq = Math.pow(nodeX - viewportCenterX, 2) + Math.pow(node.y - viewportCenterY, 2);

      if (distanceSq < minDistanceSq) {
        minDistanceSq = distanceSq;
        nearestNode = node;
      }
    });

    if (nearestNode !== null && (nearestNode as TechNode).y !== undefined) {
      const nn = nearestNode as TechNode; // Assign to a new const with the asserted type
      const targetScrollLeft = getXPosition(nn.year) * zoom - containerDimensions.width / 2;
      const targetScrollTop = nn.y! * zoom - containerDimensions.height / 2;

      smoothScrollTree({
        left: Math.max(0, targetScrollLeft),
        top: Math.max(0, targetScrollTop),
      });
    }
  }, [data.nodes, containerDimensions, horizontalScrollContainerRef, getXPosition, smoothScrollTree]);

  // Memoized helper functions

  const formatYear = useCallback((year: number) => {
    if (year === 0) return "1"; // Year 0 doesn't exist
    const absYear = Math.abs(year);
    return year < 0 ? `${absYear} BCE` : `${year}`;
  }, []);

  // Helper function to get a unique key for a connection
  const getLinkKey = useCallback((link: TechTreeLink) => `${link.source}-${link.target}`, []);

  const shouldHighlightLink = useCallback(
    (link: TechTreeLink, index: number) => {
      // If a node is selected
      if (selectedNodeId) {
        return link.source === selectedNodeId || link.target === selectedNodeId;
      }
      // If a link is selected
      if (selectedLinkKey !== null) {
        return getLinkKey(link) === selectedLinkKey;
      }
      // If a node is being hovered
      if (hoveredNodeId) {
        return link.source === hoveredNodeId || link.target === hoveredNodeId;
      }
      // If a link is being hovered
      if (hoveredLinkIndex === index) return true;
      return false;
    },
    [hoveredLinkIndex, hoveredNodeId, selectedNodeId, selectedLinkKey, getLinkKey]
  );

  const isNodeConnectedToSelectedLink = useCallback(
    (nodeId: string) => {
      if (selectedLinkKey === null) return false;
      const [sourceId, targetId] = selectedLinkKey.split('-');
      return sourceId === nodeId || targetId === nodeId;
    },
    [selectedLinkKey]
  );

  const containerWidth = useMemo(
    () =>
      Math.max(
        data.nodes.length
          ? getXPosition(Math.max(...data.nodes.map((n) => n.year))) + PADDING
          : containerDimensions.width,
        containerDimensions.width
      ),
    [data.nodes, getXPosition, containerDimensions.width]
  );
  const timelineMaxYear = useMemo(
    () =>
      data.nodes.length
        ? Math.max(...data.nodes.map((n) => n.year))
        : DEFAULT_TIMELINE_MAX_YEAR,
    [data.nodes]
  );
  // Rebuilt only when the node set changes, not on every scroll — the minimap
  // renders one element per node, so an unstable array prop meant re-rendering
  // ~2,500 dots on every scroll frame.
  const minimapNodes = useMemo<TechTreeMinimapNode[]>(
    () =>
      data.nodes.map((node) => ({
        id: node.id,
        x: getXPosition(node.year),
        y: node.y || 0,
        year: node.year,
      })),
    [data.nodes, getXPosition]
  );

  const nodeById = useMemo(
    () => new Map(data.nodes.map((node) => [node.id, node])),
    [data.nodes]
  );
  const nodeIndexById = useMemo(
    () => new Map(data.nodes.map((node, index) => [node.id, index])),
    [data.nodes]
  );
  const linkIndexByIdentity = useMemo(
    () =>
      new Map(
        data.links.map((link, index) => [
          `${link.source}|${link.target}|${link.type}`,
          index,
        ])
      ),
    [data.links]
  );

  const { zoomLevel: treeZoomLevel, zoomRef, setZoomAtPoint } = usePinchZoom(
    horizontalScrollContainerRef,
    {
      enabled: isTouchDevice,
      minZoom: MIN_TREE_ZOOM,
      maxZoom: MAX_TREE_ZOOM,
      contentWidth: containerWidth,
      contentHeight: totalHeight,
      contentOffsetTop: TIMELINE_HEIGHT,
      pinchingRef: isPinchingRef,
      zoomHostRef: treeShellRef,
      scrollBoundsRef,
      scaleWrapperRef,
      // Scroll events are ignored mid-pinch, so listeners (the minimap, the
      // viewport culling) catch up on the final position here.
      onPinchEnd: () => {
        horizontalScrollContainerRef.current?.dispatchEvent(new Event("scroll"));
      },
    }
  );
  zoomLevelRef.current = treeZoomLevel;

  const getViewportAnchor = useCallback(() => {
    const container = horizontalScrollContainerRef.current;
    if (!container) {
      return {
        x: containerDimensions.width / 2,
        y: containerDimensions.height / 2,
      };
    }

    return {
      x: container.clientWidth / 2,
      y: container.clientHeight / 2,
    };
  }, [containerDimensions.height, containerDimensions.width]);

  const updateZoom = useCallback(
    (
      nextZoom: number,
      anchor = getViewportAnchor(),
      options?: { behavior?: ScrollBehavior }
    ) => {
      setZoomAtPoint(nextZoom, anchor, options);
    },
    [getViewportAnchor, setZoomAtPoint]
  );

  const stepZoom = useCallback(
    (direction: 1 | -1, anchor?: { x: number; y: number }) => {
      const targetZoom = Number(
        Math.min(
          MAX_TREE_ZOOM,
          Math.max(MIN_TREE_ZOOM, (zoomRef.current ?? 1) + direction * DESKTOP_ZOOM_STEP)
        ).toFixed(2)
      );
      updateZoom(targetZoom, anchor);
    },
    [updateZoom, zoomRef]
  );

  useLayoutEffect(() => {
    if (!isPinchingRef.current) return;

    const liveZoom = zoomRef.current ?? 1;
    if (scrollBoundsRef.current) {
      scrollBoundsRef.current.style.width = `${containerWidth * liveZoom}px`;
      scrollBoundsRef.current.style.height = `${totalHeight * liveZoom}px`;
      scrollBoundsRef.current.style.minHeight = "0px";
    }
    if (scaleWrapperRef.current) {
      scaleWrapperRef.current.style.transform = `scale(${liveZoom})`;
    }
    treeShellRef.current?.style.setProperty("--tree-zoom", String(liveZoom));
  });

  const zoomedTreeWidth = containerWidth * treeZoomLevel;
  const zoomedTreeHeight = totalHeight * treeZoomLevel;
  const scrollShellHeight = Math.max(
    containerDimensions.height,
    TIMELINE_HEIGHT + zoomedTreeHeight
  );

  const getNodeConnections = useCallback(
    (nodeId: string) => {
      // The tooltip's info icons read details/detailsSource off each link
      const withLinkDetails = (link: TechTreeLink): TechTreeLink => {
        const linkDetails = techDetails?.links[linkDetailsKey(link)];
        return linkDetails ? { ...link, ...linkDetails } : link;
      };

      // First get all special connections
      const replaced = data.links
        .filter((link) => link.target === nodeId && link.type === "Obsolescence")
        .map((link) => ({
          node: nodeById.get(link.source),
          link: withLinkDetails(link)
        }))
        .filter((item): item is { node: TechNode; link: TechTreeLink } => item.node !== undefined)
        .sort((a, b) => a.node.year - b.node.year);

      const replacedBy = data.links
        .filter((link) => link.source === nodeId && link.type === "Obsolescence")
        .map((link) => ({
          node: nodeById.get(link.target),
          link: withLinkDetails(link)
        }))
        .filter((item): item is { node: TechNode; link: TechTreeLink } => item.node !== undefined)
        .sort((a, b) => b.node.year - a.node.year);

      const independentlyInvented = data.links
        .filter((link) => 
          (link.source === nodeId || link.target === nodeId) && 
          link.type === "Independently invented"
        )
        .map((link) => {
          const otherNodeId = link.source === nodeId ? link.target : link.source;
          return {
            node: nodeById.get(otherNodeId),
            link: withLinkDetails(link)
          };
        })
        .filter((item): item is { node: TechNode; link: TechTreeLink } => item.node !== undefined)
        .sort((a, b) => a.node.year - b.node.year);

      const concurrentDevelopment = data.links
        .filter((link) => 
          (link.source === nodeId || link.target === nodeId) && 
          link.type === "Concurrent development"
        )
        .map((link) => {
          const otherNodeId = link.source === nodeId ? link.target : link.source;
          return {
            node: nodeById.get(otherNodeId),
            link: withLinkDetails(link)
          };
        })
        .filter((item): item is { node: TechNode; link: TechTreeLink } => item.node !== undefined)
        .sort((a, b) => a.node.year - b.node.year);

      // Create sets of IDs for special connections to exclude
      const specialNodeIds = new Set([
        ...replaced.map(item => item.node.id),
        ...replacedBy.map(item => item.node.id),
        ...independentlyInvented.map(item => item.node.id),
        ...concurrentDevelopment.map(item => item.node.id)
      ]);

      // Get regular connections, excluding any that are in special categories
      const ancestors = data.links
        .filter((link) => 
          link.target === nodeId && 
          !specialNodeIds.has(link.source) &&
          !["Obsolescence", "Independently invented", "Concurrent development"].includes(link.type)
        )
        .map((link) => ({
          node: nodeById.get(link.source),
          link: withLinkDetails(link)
        }))
        .filter((item): item is { node: TechNode; link: TechTreeLink } => item.node !== undefined)
        // Sort ancestors by year (most recent first)
        .sort((a, b) => b.node.year - a.node.year);

      const children = data.links
        .filter((link) => 
          link.source === nodeId && 
          !specialNodeIds.has(link.target) &&
          !["Obsolescence", "Independently invented", "Concurrent development"].includes(link.type)
        )
        .map((link) => ({
          node: nodeById.get(link.target),
          link: withLinkDetails(link)
        }))
        .filter((item): item is { node: TechNode; link: TechTreeLink } => item.node !== undefined)
        // Sort children by year (earliest first)
        .sort((a, b) => a.node.year - b.node.year);

      return { 
        ancestors, 
        children, 
        replaced, 
        replacedBy,
        independentlyInvented,
        concurrentDevelopment
      };
    },
    [data.links, nodeById, techDetails]
  );

  useEffect(() => {
    // Add your existing style element content
    const style = document.createElement("style");
    style.textContent = `
      body {
        background-color: rgb(254 252 232); /* This is the Tailwind yellow-50 color */
      }
      .fast-smooth-scroll {
        scroll-behavior: smooth;
        scroll-timeline: none;
        scroll-behavior-instant-stop: true;
      }
    
      .scrolling .tech-node,
      .scrolling path,
      .scrolling .connection,
      .scrolling g,
      .scrolling line,
      .scrolling circle,
      .scrolling rect,
      .scrolling text {
        pointer-events: none !important;
      }
    `;
    document.head.appendChild(style);

    return () => {
      document.head.removeChild(style);
    };
  }, []);

  // Add this memoized search index
  const searchIndex = useMemo(() => {
    const index = new Map<
      string,
      {
        node: TechNode;
        searchableText: string;
      }
    >();

    data.nodes.forEach((node) => {
      const searchableText = [
        node.title,
        node.subtitle,
        node.description,
        node.inventors?.join(" "),
        node.organizations?.join(" "),
        node.fields.join(" "),
        node.subfields?.join(" "),
        // Searchable once the details payload has arrived
        techDetails?.nodes[node.id]?.details,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      index.set(node.id, { node, searchableText });
    });

    return index;
  }, [data.nodes, techDetails]);

  // Replace the existing handleSearch with this optimized version
  const handleSearch = useCallback(
    (query: string) => {
      if (!query.trim()) {
        setSearchResults([]);
        return;
      }

      const results: SearchResult[] = [];
      const searchTerms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const addedNodes = new Set<string>();

      // Early return for year searches
      const yearMatch = query.match(/^-?\d+(?:\s*(?:BC|BCE))?$/i);
      if (yearMatch) {
        const year = parseInt(query.replace(/\s*(?:BC|BCE)/i, ""));
        const isBCE = query.toLowerCase().includes("bc");
        const adjustedYear = isBCE ? -year : year;

        // Only add year navigation for valid years
        if (adjustedYear !== 0) {
          const years = data.nodes.map((n) => n.year);
          const minYear = Math.min(...years);
          const maxYear = Math.max(...years);

          if (adjustedYear >= minYear && adjustedYear <= maxYear) {
            results.push({
              type: "year",
              text: `Go to year ${isBCE ? `${year} BCE` : year}`,
              matchScore: 1000, // Give year results a very high score
              year: adjustedYear,
            });
          }
        }
      }

      const lowerTrimmedQuery = query.toLowerCase().trim();
      const fullWordRegex = new RegExp(`\\b${escapeRegExp(lowerTrimmedQuery)}\\b`);

      // Continue with text search. Every match is collected before ranking:
      // the index is in chronological order, so stopping at the first
      // MAX_SEARCH_RESULTS hits dropped strong matches from later centuries.
      for (const [nodeId, { node, searchableText }] of searchIndex) {
        if (addedNodes.has(nodeId)) continue;

        const matchesAllTerms = searchTerms.every((term) =>
          searchableText.includes(term)
        );

        if (matchesAllTerms) {
          let score = 0;
          const lowerTitle = node.title.toLowerCase();
          const lowerSubtitle = node.subtitle?.toLowerCase() || "";

          // Prioritize matches in title/subtitle with new scoring
          if (fullWordRegex.test(lowerTitle)) {
            score += 15; // Highest score for full word match
          } else if (lowerTitle.startsWith(lowerTrimmedQuery)) {
            score += 10; // Medium score for startsWith
          } else if (lowerTitle.includes(lowerTrimmedQuery)) {
            score += 5; // Base score for includes
          }

          if (fullWordRegex.test(lowerSubtitle)) {
            score += 8; // Highest score for subtitle full word match
          } else if (lowerSubtitle.startsWith(lowerTrimmedQuery)) {
            score += 5; // Medium score for subtitle startsWith
          } else if (lowerSubtitle.includes(lowerTrimmedQuery)) {
            score += 2; // Base score for subtitle includes
          }

          if (score > 0) {
            results.push({
              type: "node",
              node,
              text: node.title,
              // Use original formatYear call
              subtext: `${formatYear(node.year)} ${
                node.subtitle ? ` – ${node.subtitle}` : ""
              }`,
              matchScore: score,
            });
            addedNodes.add(nodeId);
            continue;
          }

          // Check other fields only if necessary
          if (!addedNodes.has(nodeId)) {
            const actualInventors = node.inventors?.filter(inv => inv.toLowerCase() !== 'unknown') || [];
            const matchingInventors = actualInventors.filter(inv => inv.toLowerCase().includes(query.toLowerCase()));

            if (matchingInventors.length > 0) {
              results.push({
                type: "person",
                node,
                text: matchingInventors.join(", "),
                // Use original formatYear call
                subtext: `${node.type === "Discovery" ? "Discovered" : "Invented"} ${node.title} (${formatYear(node.year)})`,
                matchScore: 5,
              });
              addedNodes.add(nodeId);
              continue;
            }

            if (
              node.organizations?.some((org) =>
                org.toLowerCase().includes(query.toLowerCase())
              )
            ) {
              results.push({
                type: "organization",
                node,
                text: node.organizations.join(", "),
                // Use original formatYear call
                subtext: `Developed ${node.title} (${formatYear(node.year)})`,
                matchScore: 3,
              });
              addedNodes.add(nodeId);
              continue;
            }
          }

          // Every term matched somewhere, just not as one phrase in the title
          // or a name: "engine steam", or a word only in the description.
          // Still a hit, ranked below direct matches.
          const allTermsInTitle = searchTerms.every((term) => lowerTitle.includes(term));
          results.push({
            type: "node",
            node,
            text: node.title,
            subtext: `${formatYear(node.year)} ${
              node.subtitle ? ` – ${node.subtitle}` : ""
            }`,
            matchScore: allTermsInTitle ? 4 : 1,
          });
          addedNodes.add(nodeId);
        }
      }

      results.sort((a, b) => b.matchScore - a.matchScore);
      setSearchResults(results.slice(0, MAX_SEARCH_RESULTS));
    },
    // Restore original dependencies
    [searchIndex, data.nodes, formatYear]
  );

  // Update handleSelectResult to account for zoom level
  const handleSelectResult = useCallback(
    (result: SearchResult) => {
      if (result.type === "year" && result.year) {
        const xPosition = getXPosition(result.year) * treeZoomLevel;
        const horizontalPosition = xPosition - (window.innerWidth / 2);
        smoothScrollTree({ left: Math.max(0, horizontalPosition) });
      } else if (result.node) {
        handleNodeClick(result.node.title);
      }
    },
    [getXPosition, handleNodeClick, treeZoomLevel, smoothScrollTree]
  );

  const isNodeFiltered = useCallback(
    (node: TechNode) => {
      // Apply field filters
      if (filters.fields.size > 0) {
        const nodeFields = node.fields || [];
        if (!nodeFields.some((field) => filters.fields.has(field))) {
          return false;
        }
      }

      // Apply subfield filters
      if (filters.subfields.size > 0) {
        const nodeSubfields = node.subfields || [];
        if (!nodeSubfields.some((subfield) => filters.subfields.has(subfield))) {
          return false;
        }
      }

      // Apply country filters
      if (filters.countries.size > 0) {
        // Combine historical and modern countries
        const nodeCountries = [
          ...(node.countryHistorical?.split(",").map((c) => c.trim()) || []),
          ...(node.countryModern
            ?.split(",")
            .map((c) => c.trim())
            .filter(Boolean) || []),
        ];
        if (!nodeCountries.some((country: string) => filters.countries.has(country))) {
          return false;
        }
      }

      // Apply city filters
      if (filters.cities.size > 0) {
        const nodeCities = node.city ? node.city.split(",").map((c) => c.trim()) : [];
        if (!nodeCities.some((city: string) => filters.cities.has(city))) {
          return false;
        }
      }

      // Apply recognition filters
      if (filters.recognition.size > 0) {
        const nodeRecognition = node.recognition ?? [];
        if (!nodeRecognition.some((r) => filters.recognition.has(r.name))) {
          return false;
        }
      }

      return true;
    },
    [filters.fields, filters.subfields, filters.countries, filters.cities, filters.recognition]
  );

  const getAvailableFilters = useMemo(
    () => ({
      fields: Array.from(new Set(data.nodes.flatMap((n) => n.fields))).sort(),
      subfields: Array.from(new Set(data.nodes.flatMap((n) => n.subfields || []))).sort(),
      countries: Array.from(
        new Set(
          data.nodes.flatMap((n) => [
            ...(n.countryHistorical
              ?.split(",")
              .map((c) => c.trim())
              .filter(Boolean) || []),
            ...(n.countryModern
              ?.split(",")
              .map((c) => c.trim())
              .filter(Boolean) || []),
          ])
        )
      ).sort(),
      cities: Array.from(
        new Set(
          data.nodes.flatMap((n) =>
            n.city
              ? n.city
                  .split(",")
                  .map((c) => c.trim())
                  .filter(Boolean)
              : []
          )
        )
      ).sort(),
      recognition: Array.from(
        new Set(data.nodes.flatMap((n) => (n.recognition ?? []).map((r) => r.name)))
      ).sort(),
    }),
    [data.nodes]
  );

  // Create a Set of filtered node IDs, but only when filters are active
  const filteredNodeIds = useMemo(() => {
    const hasActiveFilters =
      filters.fields.size > 0 ||
      filters.subfields.size > 0 ||
      filters.countries.size > 0 ||
      filters.cities.size > 0 ||
      filters.recognition.size > 0;

    if (!hasActiveFilters) {
      return new Set<string>();
    }

    return new Set<string>(
      data.nodes.filter((node) => isNodeFiltered(node)).map((node) => node.id)
    );
  }, [filters, data.nodes, isNodeFiltered]);

  const selectedConnectionNodeIds = useMemo(() => {
    if (selectedLinkKey === null) return new Set<string>();
    // Parse the selectedLinkKey to get source and target
    const [source, target] = selectedLinkKey.split('-');
    return new Set([source, target]);
  }, [selectedLinkKey]);

  const adjacentNodeIds = useMemo(() => {
    if (!selectedNodeId) return new Set<string>();
    return new Set(
      data.links
        .filter((link) => link.source === selectedNodeId || link.target === selectedNodeId)
        .map((link) => (link.source === selectedNodeId ? link.target : link.source))
    );
  }, [selectedNodeId, data.links]);

  // Effect to handle initial node selection from URL parameter
  const hasScrolledToInitialNode = useRef(false);
  const initialNodeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // Only run once after data is loaded and if we haven't scrolled yet
    if (isLoading || data.nodes.length === 0 || hasScrolledToInitialNode.current) return;

    // Support both ?node= (new) and ?initialNodeId= (legacy) params
    const nodeId = searchParams.get('node') || searchParams.get('initialNodeId');
    const nodeToSelect = nodeId ? nodeById.get(nodeId) : undefined;

    // A shared link can point at a tech newer than the cached copy on screen;
    // wait for the fresh data before giving up on it.
    if (nodeId && !nodeToSelect && !hasFreshData) return;
    hasScrolledToInitialNode.current = true; // Mark as done to prevent re-runs
    if (!nodeToSelect) return;

    // Use a slight delay to ensure the layout is stable before scrolling
    initialNodeTimerRef.current = setTimeout(() => {
      handleNodeClickRef.current(nodeToSelect.title);
    }, 100);
  }, [isLoading, data.nodes, nodeById, searchParams, hasFreshData]);

  useEffect(() => {
    return () => {
      if (initialNodeTimerRef.current) clearTimeout(initialNodeTimerRef.current);
    };
  }, []);

  // On mobile we go straight to selection, so hover state is desktop-only
  const handleNodeHover = useCallback(
    (node: TechNode) => {
      // On mobile, don't update hover state as we'll go straight to selection
      if (!isMobile) {
        setHoveredNode(node);
        setHoveredNodeId(node.id);
      }
    },
    [isMobile]
  );

  // Lineage follows "built upon" style edges only: sideways relationships say
  // two things arose separately, not that one descends from the other.
  const NON_LINEAGE_LINK_TYPES = useMemo(
    () => new Set(["Independently invented", "Concurrent development"]),
    []
  );

  // Adjacency built once per data set, so a traversal is a map lookup per step
  // instead of a full scan of all ~3,900 links per node.
  const { parentsByNode, childrenByNode } = useMemo(() => {
    const parents = new Map<string, string[]>();
    const children = new Map<string, string[]>();

    for (const link of data.links) {
      if (NON_LINEAGE_LINK_TYPES.has(link.type)) continue;

      const existingParents = parents.get(link.target);
      if (existingParents) existingParents.push(link.source);
      else parents.set(link.target, [link.source]);

      const existingChildren = children.get(link.source);
      if (existingChildren) existingChildren.push(link.target);
      else children.set(link.source, [link.target]);
    }

    return { parentsByNode: parents, childrenByNode: children };
  }, [data.links, NON_LINEAGE_LINK_TYPES]);

  // Everything reachable from startId, excluding startId itself. Each call
  // builds its own result set: the previous version threaded one shared
  // accumulator through the recursion and then cached that same set under
  // every node it passed through, so asking about one node returned the
  // lineage of whichever node had been asked about first.
  const collectReachable = useCallback(
    (startId: string, adjacency: Map<string, string[]>): Set<string> => {
      const result = new Set<string>();
      const stack = [startId];

      while (stack.length > 0) {
        const current = stack.pop()!;
        const next = adjacency.get(current);
        if (!next) continue;

        for (const id of next) {
          // Skipping startId also keeps cycles through it from looping.
          if (id === startId || result.has(id)) continue;
          result.add(id);
          stack.push(id);
        }
      }

      return result;
    },
    []
  );

  // Caches are invalidated during render rather than in an effect, so a render
  // that lands between new data and the effect can't serve stale lineage.
  const lineageCacheKeyRef = useRef(data.links);
  if (lineageCacheKeyRef.current !== data.links) {
    lineageCacheKeyRef.current = data.links;
    ancestorsCache.current.clear();
    descendantsCache.current.clear();
  }

  // Callers must treat the result as read-only: it is the cached instance, and
  // the minimap compares these sets by reference.
  const getAllAncestors = useCallback(
    (nodeId: string): Set<string> => {
      const cached = ancestorsCache.current.get(nodeId);
      if (cached) return cached;

      const result = collectReachable(nodeId, parentsByNode);
      ancestorsCache.current.set(nodeId, result);
      return result;
    },
    [collectReachable, parentsByNode]
  );

  const getAllDescendants = useCallback(
    (nodeId: string): Set<string> => {
      const cached = descendantsCache.current.get(nodeId);
      if (cached) return cached;

      const result = collectReachable(nodeId, childrenByNode);
      descendantsCache.current.set(nodeId, result);
      return result;
    },
    [childrenByNode, collectReachable]
  );

  // Keep arrow keys from scrolling the page while the pointer is over the
  // timeline or minimap
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Get the element under the mouse pointer
      const elementUnderMouse = document.elementFromPoint(
        window.mouseX || 0,
        window.mouseY || 0
      );
      const isTimelineOrMinimap =
        elementUnderMouse?.closest(".timeline") ||
        elementUnderMouse?.closest(".minimap");

      if (
        isTimelineOrMinimap &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        e.preventDefault();
      }
    };

    // Track mouse position
    const handleMouseMove = (e: MouseEvent) => {
      window.mouseX = e.clientX;
      window.mouseY = e.clientY;
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousemove", handleMouseMove);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousemove", handleMouseMove);
    };
  }, []);

  // Add this effect to detect mobile devices
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth <= SMALL_SCREEN_WIDTH_THRESHOLD);
    };
    
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  // Handle Escape key to deselect and clear URL
  const handleEscapeKey = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      setShowSettingsMenu(false);
      // Clear all selections and highlights
      setSelectedNodeId(null);
      setSelectedLinkIndex(null);
      setSelectedLinkKey(null);
      setHoveredNode(null);
      setHoveredNodeId(null);
      setHoveredLinkIndex(null);
      setHighlightedAncestors((prev) => (prev.size ? new Set() : prev));
      setHighlightedDescendants((prev) => (prev.size ? new Set() : prev));
      // Clear URL param
      clearSelectedNodeUrl();
    }
  }, [clearSelectedNodeUrl]);

  useEffect(() => {
    window.addEventListener('keydown', handleEscapeKey);
    return () => window.removeEventListener('keydown', handleEscapeKey);
  }, [handleEscapeKey]);

  // Add effect to initialize viewport
  useEffect(() => {
    if (horizontalScrollContainerRef.current) {
      const horizontalScroll = horizontalScrollContainerRef.current.scrollLeft / treeZoomLevel;
      const verticalScroll = horizontalScrollContainerRef.current.scrollTop / treeZoomLevel;
      
      const newViewport = {
        left: horizontalScroll,
        right: horizontalScroll + containerDimensions.width / treeZoomLevel,
        top: verticalScroll,
        bottom: verticalScroll + containerDimensions.height / treeZoomLevel,
      };

      setVisibleViewport(newViewport);
      setDeferredViewport(newViewport);
    }
  }, [containerDimensions.width, containerDimensions.height, treeZoomLevel]);

  // How far past the screen edge nodes are still rendered, in tree px
  const nodeViewportBuffer = Math.min(
    Math.min(containerDimensions.width / 3, 350) / treeZoomLevel,
    MAX_NODE_VIEWPORT_BUFFER
  );

  // Simplified isNodeInViewport function
  const isNodeInViewport = useCallback(
    (node: TechNode) => {
      // Nodes without position data can't be in viewport
      if (node.x === undefined || node.y === undefined) {
        return false;
      }

      const bufferedViewport = {
        left: deferredViewportState.left - nodeViewportBuffer,
        right: deferredViewportState.right + nodeViewportBuffer,
        top: deferredViewportState.top - nodeViewportBuffer,
        bottom: deferredViewportState.bottom + nodeViewportBuffer,
      };

      // Simple bounds check
      const isVisible = (
        node.x >= bufferedViewport.left &&
        node.x <= bufferedViewport.right &&
        node.y >= bufferedViewport.top &&
        node.y <= bufferedViewport.bottom
      );
      
      return isVisible;
    },
    [deferredViewportState, nodeViewportBuffer]
  );

  // Add strict visibility check with minimal buffer
  const isNodeStrictlyInViewport = useCallback(
    (node: TechNode) => {
      // Nodes without position data can't be in viewport
      if (node.x === undefined || node.y === undefined) {
        return false;
      }

      // Use a small buffer for better user experience
      const buffer = Math.min(
        10 / treeZoomLevel,
        MAX_STRICT_VIEWPORT_BUFFER
      ); // Much smaller buffer than the display buffer
      const strictViewport = {
        left: deferredViewportState.left - buffer,
        right: deferredViewportState.right + buffer,
        top: deferredViewportState.top - buffer,
        bottom: deferredViewportState.bottom + buffer,
      };

      // Calculate node bounds (using NODE_WIDTH and estimated height)
      const nodeLeft = node.x - NODE_WIDTH / 2;
      const nodeRight = node.x + NODE_WIDTH / 2;
      const nodeTop = node.y;
      const nodeBottom = node.y + 200; // Approximate node height

      // Calculate intersection area
      const intersectionLeft = Math.max(nodeLeft, strictViewport.left);
      const intersectionRight = Math.min(nodeRight, strictViewport.right);
      const intersectionTop = Math.max(nodeTop, strictViewport.top);
      const intersectionBottom = Math.min(nodeBottom, strictViewport.bottom);

      // If there's no intersection, node is not visible
      if (intersectionLeft >= intersectionRight || intersectionTop >= intersectionBottom) {
        return false;
      }

      // Calculate intersection area
      const intersectionArea = (intersectionRight - intersectionLeft) * (intersectionBottom - intersectionTop);
      const nodeArea = NODE_WIDTH * 200; // Approximate node area

      // Node is considered visible if at least 30% of its area is in viewport
      return intersectionArea / nodeArea > 0.3;
    },
    [deferredViewportState, treeZoomLevel]
  );

  // Add memoized strictly visible nodes
  const strictlyVisibleNodes = useMemo(() => {
    return data.nodes.filter(node => isNodeStrictlyInViewport(node));
  }, [data.nodes, isNodeStrictlyInViewport]);

  // Simplified isConnectionInViewport function
  const isConnectionInViewport = useCallback(
    (link: TechTreeLink, index: number) => {
      // Get the source and target nodes
      const sourceNode = nodeById.get(link.source);
      const targetNode = nodeById.get(link.target);
      
      // If we can't find either node with valid positions, connection can't be in viewport
      if (
        sourceNode?.x === undefined ||
        sourceNode?.y === undefined ||
        targetNode?.x === undefined ||
        targetNode?.y === undefined
      ) {
        return false;
      }

      // Use a larger buffer specifically for connections to prevent them from disappearing during scrolling
      const buffer = Math.min(
        Math.min(window.innerWidth / 2, 500) / treeZoomLevel,
        MAX_CONNECTION_VIEWPORT_BUFFER
      );
      const bufferedViewport = {
        left: deferredViewportState.left - buffer,
        right: deferredViewportState.right + buffer,
        top: deferredViewportState.top - buffer,
        bottom: deferredViewportState.bottom + buffer,
      };

      // Connection is visible if either end is in viewport
      const isSourceInViewport = 
        sourceNode.x >= bufferedViewport.left &&
        sourceNode.x <= bufferedViewport.right &&
        sourceNode.y >= bufferedViewport.top &&
        sourceNode.y <= bufferedViewport.bottom;
      
      const isTargetInViewport = 
        targetNode.x >= bufferedViewport.left &&
        targetNode.x <= bufferedViewport.right &&
        targetNode.y >= bufferedViewport.top &&
        targetNode.y <= bufferedViewport.bottom;
      
      // Also check if connection crosses viewport even if endpoints are outside
      if (!isSourceInViewport && !isTargetInViewport) {
        // Calculate control points for the bezier curve (simplified approximation)
        const isSameYear = Math.abs(sourceNode.x - targetNode.x) < 160;
        const controlPointOffset = Math.min(Math.abs(sourceNode.x - targetNode.x) * 0.5, 200);
        
        let cx1, cy1, cx2, cy2;
        
        if (isSameYear) {
          // For same-year connections (s-curve)
          const horizontalOffset = 200;
          cx1 = sourceNode.x + horizontalOffset;
          cy1 = sourceNode.y - Math.sign(sourceNode.y - targetNode.y) * 50;
          cx2 = targetNode.x - horizontalOffset;
          cy2 = targetNode.y - Math.sign(targetNode.y - sourceNode.y) * 50;
        } else {
          // For regular connections
          cx1 = sourceNode.x + controlPointOffset;
          cy1 = sourceNode.y;
          cx2 = targetNode.x - controlPointOffset;
          cy2 = targetNode.y;
        }
        
        // Check if bounding box of the curve intersects the viewport
        const curveBoundingBox = {
          left: Math.min(sourceNode.x, targetNode.x, cx1, cx2),
          right: Math.max(sourceNode.x, targetNode.x, cx1, cx2),
          top: Math.min(sourceNode.y, targetNode.y, cy1, cy2),
          bottom: Math.max(sourceNode.y, targetNode.y, cy1, cy2),
        };
        
        // Return true if the bounding box of the curve intersects the viewport
        return !(
          curveBoundingBox.right < bufferedViewport.left ||
          curveBoundingBox.left > bufferedViewport.right ||
          curveBoundingBox.bottom < bufferedViewport.top ||
          curveBoundingBox.top > bufferedViewport.bottom
        );
      }
      
      return isSourceInViewport || isTargetInViewport;
    },
    [deferredViewportState, nodeById, treeZoomLevel]
  );

  // Throttled rather than debounced: a debounce restarted on every scroll
  // event never fired during a continuous pan or momentum scroll, so newly
  // revealed areas stayed blank until scrolling stopped.
  const viewportUpdateTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const pendingViewportRef = useRef<typeof visibleViewport | null>(null);
  const VIEWPORT_UPDATE_INTERVAL = 80; // ms

  const throttledViewportUpdate = useCallback((newViewport: typeof visibleViewport) => {
    pendingViewportRef.current = newViewport;
    if (viewportUpdateTimeoutRef.current) return;

    viewportUpdateTimeoutRef.current = setTimeout(() => {
      viewportUpdateTimeoutRef.current = null;
      const latest = pendingViewportRef.current;
      if (!latest) return;
      setVisibleViewport(latest);
      // Also update the deferred viewport state for visibility calculations
      setDeferredViewport(latest);
    }, VIEWPORT_UPDATE_INTERVAL);
  }, []);

  // Modify the viewport update handler
  const updateViewportState = useCallback((scrollLeft: number, scrollTop: number) => {
    const newViewport = {
      left: scrollLeft / treeZoomLevel,
      right: scrollLeft / treeZoomLevel + containerDimensions.width / treeZoomLevel,
      top: scrollTop / treeZoomLevel,
      bottom: scrollTop / treeZoomLevel + containerDimensions.height / treeZoomLevel
    };

    throttledViewportUpdate(newViewport);
  }, [containerDimensions.width, containerDimensions.height, throttledViewportUpdate, treeZoomLevel]);

  // Add cleanup for the debounce timeout
  useEffect(() => {
    return () => {
      if (viewportUpdateTimeoutRef.current) {
        clearTimeout(viewportUpdateTimeoutRef.current);
      }
    };
  }, []);

  // Update the scroll handler to find containers at the right time
  useEffect(() => {
    const container = horizontalScrollContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      if (isPinchingRef.current) return;
      if (programmaticScrollRef.current) {
        programmaticScrollMovedRef.current = true;
        const target = programmaticScrollTargetRef.current;
        const reachedTarget = !!target &&
          Math.abs(container.scrollLeft - target.left) <= 1 &&
          Math.abs(container.scrollTop - target.top) <= 1;
        armProgrammaticScrollSettle(
          reachedTarget ? PROGRAMMATIC_SCROLL_SETTLE_MS : PROGRAMMATIC_SCROLL_STALL_MS
        );
      }
      updateViewportState(container.scrollLeft, container.scrollTop);
    };

    // The user grabbing the tree mid-animation takes over: from then on it's
    // their scroll, so sticky connections apply again.
    const handleUserTakeover = () => {
      if (!programmaticScrollRef.current) return;
      programmaticScrollRef.current = false;
      programmaticScrollTargetRef.current = null;
      if (programmaticScrollTimerRef.current) {
        clearTimeout(programmaticScrollTimerRef.current);
        programmaticScrollTimerRef.current = null;
      }
    };

    const handleScrollEnd = () => {
      if (programmaticScrollRef.current) armProgrammaticScrollSettle(PROGRAMMATIC_SCROLL_SETTLE_MS);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('scrollend', handleScrollEnd);
    container.addEventListener('wheel', handleUserTakeover, { passive: true });
    container.addEventListener('touchstart', handleUserTakeover, { passive: true });
    container.addEventListener('pointerdown', handleUserTakeover, { passive: true });
    window.addEventListener('resize', handleScroll);
    handleScroll();

    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('scrollend', handleScrollEnd);
      container.removeEventListener('wheel', handleUserTakeover);
      container.removeEventListener('touchstart', handleUserTakeover);
      container.removeEventListener('pointerdown', handleUserTakeover);
      window.removeEventListener('resize', handleScroll);
    };
  }, [containerDimensions, updateViewportState, armProgrammaticScrollSettle]);

  useEffect(() => () => {
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (!hasFinePointer) return;

    const container = horizontalScrollContainerRef.current;
    if (!container) return;

    const handleWheelZoom = (event: WheelEvent) => {
      if (isPinchingRef.current || !(event.ctrlKey || event.metaKey)) return;

      // Stop the browser zooming the whole page either way; it breaks the
      // full-screen layout.
      event.preventDefault();

      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-no-tree-zoom='true']")) return;

      const rect = container.getBoundingClientRect();
      const anchor = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
      const nextZoom = Number(
        Math.min(
          MAX_TREE_ZOOM,
          // zoomRef, not state: a trackpad pinch sends many wheel events per
          // render, and compounding from stale state dropped zoom steps.
          Math.max(MIN_TREE_ZOOM, (zoomRef.current ?? 1) * Math.exp(-event.deltaY * 0.0025))
        ).toFixed(3)
      );

      updateZoom(nextZoom, anchor);
    };

    container.addEventListener("wheel", handleWheelZoom, { passive: false });

    return () => {
      container.removeEventListener("wheel", handleWheelZoom);
    };
  }, [hasFinePointer, updateZoom, zoomRef]);

  useEffect(() => {
    if (!hasFinePointer) return;

    const handleKeyboardZoom = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }

      if (!(event.ctrlKey || event.metaKey)) return;

      if (event.key === "=" || event.key === "+") {
        event.preventDefault();
        stepZoom(1);
      } else if (event.key === "-") {
        event.preventDefault();
        stepZoom(-1);
      } else if (event.key === "0") {
        event.preventDefault();
        updateZoom(1, getViewportAnchor());
      }
    };

    window.addEventListener("keydown", handleKeyboardZoom);

    return () => {
      window.removeEventListener("keydown", handleKeyboardZoom);
    };
  }, [getViewportAnchor, hasFinePointer, stepZoom, updateZoom]);

  // Add this memoized function for calculating node opacity
  const getNodeOpacity = useCallback(
    (node: TechNode) => {
      // If a node is selected
      if (selectedNodeId) {
        if (node.id === selectedNodeId) return 1;
        if (adjacentNodeIds.has(node.id)) return 1;
        if (highlightedAncestors.has(node.id)) return 1;
        if (highlightedDescendants.has(node.id)) return 1;
        return 0.2;
      }
      // If a link is selected
      if (selectedLinkKey !== null) {
        return isNodeConnectedToSelectedLink(node.id) ? 1 : 0.2;
      }
      // If filters are applied (filteredNodeIds is empty when none are)
      if (filteredNodeIds.size > 0) {
        return filteredNodeIds.has(node.id) ? 1 : 0.2;
      }
      // Default state - fully visible
      return 1;
    },
    [selectedNodeId, selectedLinkKey, filteredNodeIds, adjacentNodeIds, isNodeConnectedToSelectedLink, highlightedAncestors, highlightedDescendants]
  );

  // Add this memoized function for calculating link opacity
  const getLinkOpacity = useCallback(
    (link: TechTreeLink) => {
      // If a node is selected
      if (selectedNodeId) {
        // If this is a connection between highlighted nodes
        if (
          (highlightedAncestors.has(link.source) &&
            highlightedAncestors.has(link.target)) ||
          (highlightedDescendants.has(link.source) &&
            highlightedDescendants.has(link.target))
        ) {
          return 1;
        }
        // If this is a connection to/from the selected node
        if (link.source === selectedNodeId || link.target === selectedNodeId) {
          return 1;
        }
        return 0.2;
      }
      // If a link is selected
      if (selectedLinkKey !== null) {
        return getLinkKey(link) === selectedLinkKey ? 1 : 0.2;
      }
      // If filters are applied (filteredNodeIds is empty when none are)
      if (filteredNodeIds.size > 0) {
        return filteredNodeIds.has(link.source) || filteredNodeIds.has(link.target) ? 1 : 0.2;
      }
      return 1;
    },
    [selectedNodeId, selectedLinkKey, filteredNodeIds, highlightedAncestors, highlightedDescendants, getLinkKey]
  );

  const previousCalculation = useRef<TechTreeVisibleElements>({
    visibleNodes: [],
    visibleConnections: [],
    nodeVisibleConnections: 0,
    stickyVisibleConnections: 0,
    invisibleViewportConnections: 0
  });
  // Add these near the top of the component with other refs
  const connectionLookupCache = useRef<Map<string, Set<number>>>(new Map());
  const lastFrameData = useRef<{
    nodes: TechNode[];
    links: TechTreeLink[];
    selectedNodeId: string | null;
    selectedLinkIndex: number | null;
    highlightedAncestors: string;
    highlightedDescendants: string;
    filteredNodeIds: string;
    viewport: { left: number; right: number; top: number; bottom: number };
    connectionMode: 'all' | 'optimized' | 'minimal';
  } | null>(null);

  // Drop the sticky connections accumulated in optimized mode and force a recalculation,
  // leaving only the connections driven by currently visible nodes
  const resetVisibleConnections = useCallback(() => {
    previousCalculation.current = {
      ...previousCalculation.current,
      visibleConnections: [],
      stickyVisibleConnections: 0
    };
    lastFrameData.current = null;
    setConnectionResetToken(token => token + 1);
  }, []);
  resetVisibleConnectionsRef.current = resetVisibleConnections;

  // Add this helper function to get connections for a node
  const getNodeConnectionIndices = useCallback((nodeId: string): Set<number> => {
    if (connectionLookupCache.current.has(nodeId)) {
      return connectionLookupCache.current.get(nodeId)!;
    }
    
    const connections = new Set<number>();
    data.links.forEach((link, index) => {
      if (link.source === nodeId || link.target === nodeId) {
        connections.add(index);
      }
    });
    
    connectionLookupCache.current.set(nodeId, connections);
    return connections;
  }, [data.links]);

  // The connections SVG only spans the area around the viewport, in tree
  // coordinates, with a matching viewBox so paths keep their tree
  // coordinates. Sized to the whole tree (over 130,000px wide) it made the
  // browser composite and repaint one enormous surface on every scroll update.
  // Paths reaching past the box are clipped, which is fine since that part is
  // off screen. The margin is a full screen in each direction so a fast pan
  // doesn't outrun the throttled viewport updates; edges snap to a coarse grid
  // so the box doesn't change size on every update.
  const connectionsSvgBox = useMemo(() => {
    const SNAP = 500;
    const marginX = Math.max(
      MAX_CONNECTION_VIEWPORT_BUFFER,
      containerDimensions.width / treeZoomLevel
    );
    const marginY = Math.max(
      MAX_CONNECTION_VIEWPORT_BUFFER,
      containerDimensions.height / treeZoomLevel
    );
    const left = Math.max(0, Math.floor((deferredViewportState.left - marginX) / SNAP) * SNAP);
    const top = Math.max(0, Math.floor((deferredViewportState.top - marginY) / SNAP) * SNAP);
    const right = Math.min(
      containerWidth,
      Math.ceil((deferredViewportState.right + marginX) / SNAP) * SNAP
    );
    const bottom = Math.min(
      totalHeight,
      Math.ceil((deferredViewportState.bottom + marginY) / SNAP) * SNAP
    );
    return {
      left,
      top,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  }, [
    deferredViewportState,
    containerDimensions.width,
    containerDimensions.height,
    treeZoomLevel,
    containerWidth,
    totalHeight,
  ]);

  // Create stable dependency values for set comparisons
  const stableHighlightedAncestorsString = useMemo(
    () => Array.from(highlightedAncestors).sort().join(','),
    [highlightedAncestors]
  );
  
  const stableHighlightedDescendantsString = useMemo(
    () => Array.from(highlightedDescendants).sort().join(','),
    [highlightedDescendants]
  );
  
  const stableFilteredNodeIdsString = useMemo(
    () => Array.from(filteredNodeIds).sort().join(','),
    [filteredNodeIds]
  );

  // Update visibleElements memo with performance logging
  const visibleElements = useMemo<TechTreeVisibleElements>(() => {
    performanceMarks.start('visibleElements');

    const stableViewport = {
      left: Math.floor(deferredViewportState.left / 100) * 100,
      right: Math.ceil(deferredViewportState.right / 100) * 100,
      top: Math.floor(deferredViewportState.top / 100) * 100,
      bottom: Math.ceil(deferredViewportState.bottom / 100) * 100
    };

    const currentFrameData = {
      nodes: data.nodes,
      links: data.links,
      selectedNodeId,
      selectedLinkIndex,
      highlightedAncestors: stableHighlightedAncestorsString,
      highlightedDescendants: stableHighlightedDescendantsString,
      filteredNodeIds: stableFilteredNodeIdsString,
      viewport: stableViewport,
      connectionMode // Add connectionMode to frame data
    };

    // Same inputs as last time: hand back the previous result rather than
    // re-scanning every node and link. This memo re-runs on each viewport
    // update, but the rounded viewport only changes every 100px.
    if (lastFrameData.current &&
        currentFrameData.nodes === lastFrameData.current.nodes &&
        currentFrameData.links === lastFrameData.current.links &&
        currentFrameData.selectedNodeId === lastFrameData.current.selectedNodeId &&
        currentFrameData.selectedLinkIndex === lastFrameData.current.selectedLinkIndex &&
        currentFrameData.highlightedAncestors === lastFrameData.current.highlightedAncestors &&
        currentFrameData.highlightedDescendants === lastFrameData.current.highlightedDescendants &&
        currentFrameData.filteredNodeIds === lastFrameData.current.filteredNodeIds &&
        currentFrameData.viewport.left === lastFrameData.current.viewport.left &&
        currentFrameData.viewport.right === lastFrameData.current.viewport.right &&
        currentFrameData.viewport.top === lastFrameData.current.viewport.top &&
        currentFrameData.viewport.bottom === lastFrameData.current.viewport.bottom &&
        currentFrameData.connectionMode === lastFrameData.current.connectionMode) {
      memoEffectiveness.track(true);
      performanceMarks.end('visibleElements');
      return previousCalculation.current;
    }

    memoEffectiveness.track(false);
    lastFrameData.current = currentFrameData;

    // --- Phase 1: Determine baseVisibleNodeIds (common start for mobile/desktop) ---
    const baseVisibleNodeIds = new Set<string>();

    const addRequiredNodeToSet = (nodeId: string | null | undefined, targetSet: Set<string>) => {
      if (!nodeId || targetSet.has(nodeId)) return;
      targetSet.add(nodeId);
      // Add immediate neighbors for context, but don't recurse deeply here
      const connections = getNodeConnectionIndices(nodeId);
      connections.forEach(index => {
        const link = data.links[index];
        if (link) {
          if (link.source === nodeId && !targetSet.has(link.target)) targetSet.add(link.target);
          else if (link.target === nodeId && !targetSet.has(link.source)) targetSet.add(link.source);
        }
      });
    };
    
    addRequiredNodeToSet(selectedNodeId, baseVisibleNodeIds);

    if (selectedLinkIndex !== null) {
        const selectedLink = data.links[selectedLinkIndex];
        if (selectedLink) {
            if (!baseVisibleNodeIds.has(selectedLink.source)) baseVisibleNodeIds.add(selectedLink.source);
            if (!baseVisibleNodeIds.has(selectedLink.target)) baseVisibleNodeIds.add(selectedLink.target);
        }
    }

    highlightedAncestors.forEach(nodeId => addRequiredNodeToSet(nodeId, baseVisibleNodeIds));
    highlightedDescendants.forEach(nodeId => addRequiredNodeToSet(nodeId, baseVisibleNodeIds));

    data.nodes.forEach(node => {
      if (isNodeInViewport(node)) {
        baseVisibleNodeIds.add(node.id);
      }
    });

    const finalVisibleNodeIds = new Set<string>(baseVisibleNodeIds);
    let nodeVisibleConnections = 0;
    let stickyVisibleConnections = 0;
    let invisibleViewportConnections = 0;

    const currentFrameDrivenConnectionIndices = new Set<number>();
    const previousVisibleConnections = new Set(previousCalculation.current.visibleConnections.map(link => 
      linkIndexByIdentity.get(`${link.source}|${link.target}|${link.type}`) ?? -1
    ).filter(index => index !== -1));

    if (connectionMode === 'all') {
      // Show all connections in viewport
      data.links.forEach((link, index) => {
        if (isConnectionInViewport(link, index)) {
          currentFrameDrivenConnectionIndices.add(index);
          nodeVisibleConnections++;
        }
      });
    } else if (connectionMode === 'minimal') {
      // Show connections only when:
      // 1. They're selected
      // 2. They're attached to a selected node
      // 3. They're part of the subgraph being filtered (ancestors/descendants)
      // 4. They're between filtered nodes (when filters are active)
      data.links.forEach((link, index) => {
        const isSelected = selectedLinkKey === getLinkKey(link);
        const isAttachedToSelected = selectedNodeId && (link.source === selectedNodeId || link.target === selectedNodeId);
        const isInFilteredSubgraph = (highlightedAncestors.has(link.source) || highlightedAncestors.has(link.target) ||
                                    highlightedDescendants.has(link.source) || highlightedDescendants.has(link.target));
        const touchesFilteredNode = filteredNodeIds.size > 0 && 
                                  (filteredNodeIds.has(link.source) || filteredNodeIds.has(link.target));
        
        if (isSelected || isAttachedToSelected || isInFilteredSubgraph || touchesFilteredNode) {
          currentFrameDrivenConnectionIndices.add(index);
          nodeVisibleConnections++;
        }
      });
    } else {
      // Use the optimized visibility logic
      // First pass: Find connections where either node is visible
      data.links.forEach((link, index) => {
          if (finalVisibleNodeIds.has(link.source) || finalVisibleNodeIds.has(link.target)) {
              currentFrameDrivenConnectionIndices.add(index);
              nodeVisibleConnections++;
          }
      });

      // Second pass: Find connections that were previously visible and are still in viewport.
      // Skipped during a programmatic scroll (see programmaticScrollRef).
      if (!programmaticScrollRef.current) previousVisibleConnections.forEach(index => {
          if (!currentFrameDrivenConnectionIndices.has(index)) {
              const link = data.links[index];
              if (link && isConnectionInViewport(link, index)) {
                  currentFrameDrivenConnectionIndices.add(index);
                  stickyVisibleConnections++;
              }
          }
      });

      // Third pass: Count invisible connections in viewport. Only the dev
      // debug overlay reads this, and it's a bezier check per link.
      if (process.env.NODE_ENV === 'development') {
        data.links.forEach((link, index) => {
            if (!currentFrameDrivenConnectionIndices.has(index) && isConnectionInViewport(link, index)) {
                invisibleViewportConnections++;
            }
        });
      }
    }
    
    const newVisibleNodes = data.nodes.filter(node => finalVisibleNodeIds.has(node.id));
    const newVisibleConnections = data.links.filter((_, index) => currentFrameDrivenConnectionIndices.has(index));
    
    performanceMarks.end('visibleElements');

    const result = {
      visibleNodes: newVisibleNodes,
      visibleConnections: newVisibleConnections,
      nodeVisibleConnections,
      stickyVisibleConnections,
      invisibleViewportConnections
    };
    previousCalculation.current = result;

    return result;
    // connectionResetToken isn't read in the body; bumping it is how
    // resetVisibleConnections forces a recalculation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    data.nodes, data.links, selectedNodeId, selectedLinkIndex, deferredViewportState,
    isNodeInViewport, isConnectionInViewport, getNodeConnectionIndices,
    linkIndexByIdentity, stableHighlightedAncestorsString, stableHighlightedDescendantsString,
    stableFilteredNodeIdsString, connectionMode, selectedLinkKey, getLinkKey,
    filteredNodeIds, highlightedAncestors, highlightedDescendants,
    connectionResetToken // Bumped by resetVisibleConnections to drop sticky connections
  ]);

  // Add cleanup for caches when data changes
  useEffect(() => {
    connectionLookupCache.current.clear();
    lastFrameData.current = null;
  }, [data.links]);

  // Destructure the memoized values
  const {
    visibleNodes,
    visibleConnections,
    nodeVisibleConnections,
    stickyVisibleConnections,
    invisibleViewportConnections
  } = visibleElements;

  // Effect to manage wheel events on search and filter boxes
  useEffect(() => {
    const handleWheel = (e: WheelEvent) => {
      const targetElement = e.target as HTMLElement;
      const isScrollingList = targetElement.closest('.scrollable-results-list');

      if (!isScrollingList) {
        e.preventDefault();
      }
    };

    const handleContainerTouchMove = (e: TouchEvent) => {
      const targetElement = e.target as HTMLElement;
      const isTouchingScrollableList = targetElement.closest('.scrollable-results-list');

      if (!isTouchingScrollableList) {
        e.preventDefault();
      }
    };

    const searchBoxEl = searchBoxContainerRef.current;
    const filterBoxEl = filterBoxContainerRef.current;

    if (isClient && !isLoading) {
      if (searchBoxEl) {
        searchBoxEl.addEventListener('wheel', handleWheel, { passive: false });
        searchBoxEl.addEventListener('touchmove', handleContainerTouchMove, { passive: false });
      }
      if (filterBoxEl) {
        filterBoxEl.addEventListener('wheel', handleWheel, { passive: false });
        filterBoxEl.addEventListener('touchmove', handleContainerTouchMove, { passive: false });
      }
    }

    return () => {
      if (searchBoxEl) {
        searchBoxEl.removeEventListener('wheel', handleWheel);
        searchBoxEl.removeEventListener('touchmove', handleContainerTouchMove);
      }
      if (filterBoxEl) {
        filterBoxEl.removeEventListener('wheel', handleWheel);
        filterBoxEl.removeEventListener('touchmove', handleContainerTouchMove);
      }
    };
  }, [isClient, isLoading]); // Updated dependency array

  // Effect to disable scrolling on the jump button. It is shown exactly when
  // no node is strictly in view, so re-attach whenever that flips.
  const isJumpButtonShown = !isLoading && strictlyVisibleNodes.length === 0 && data.nodes.length > 0;
  useEffect(() => {
    const jumpButtonElement = jumpButtonRef.current;

    const preventScroll = (e: WheelEvent | TouchEvent) => {
      e.preventDefault();
    };

    if (jumpButtonElement) {
      jumpButtonElement.addEventListener('wheel', preventScroll, { passive: false });
      jumpButtonElement.addEventListener('touchmove', preventScroll, { passive: false });
    }

    // Cleanup function
    return () => {
      if (jumpButtonElement) {
        jumpButtonElement.removeEventListener('wheel', preventScroll);
        jumpButtonElement.removeEventListener('touchmove', preventScroll);
      }
    };
  }, [isJumpButtonShown]);

  // Connection handlers take the link's index into data.links, so one stable
  // function serves every connection and the memoized CurvedConnections only
  // re-render when their own props change. (Indexes into the visible list
  // were wrong as soon as that list was recomputed.)
  const handleConnectionHover = useCallback((linkIndex: number | null) => {
    setHoveredLinkIndex(linkIndex);
  }, []);

  const handleConnectionSelect = useCallback(
    (linkIndex: number) => {
      const link = data.links[linkIndex];
      if (!link) return;
      setSelectedLinkKey(getLinkKey(link));
      setSelectedLinkIndex(linkIndex);
      setSelectedNodeId(null);
      // A lineage highlight belongs to the node selection being replaced
      setHighlightedAncestors((prev) => (prev.size ? new Set() : prev));
      setHighlightedDescendants((prev) => (prev.size ? new Set() : prev));
      clearSelectedNodeUrl();
    },
    [data.links, getLinkKey, clearSelectedNodeUrl]
  );

  const handleConnectionDeselect = useCallback(() => {
    setSelectedLinkKey(null);
    setSelectedLinkIndex(null);
    setHoveredLinkIndex(null);
  }, []);

  const handleConnectionNodeClick = useCallback((title: string) => {
    handleNodeClickRef.current(title);
  }, []);

  // Same for nodes: handlers keyed by node, read through refs, so a resize or
  // selection change doesn't leave memoized nodes holding stale closures.
  const handleNodeHoverRef = useRef(handleNodeHover);
  handleNodeHoverRef.current = handleNodeHover;
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const selectedNodeIdRef = useRef(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;

  const nodeByIdRef = useRef(nodeById);
  nodeByIdRef.current = nodeById;

  const handleNodeElementClick = useCallback((nodeId: string) => {
    const node = nodeByIdRef.current.get(nodeId);
    if (node) handleNodeClickRef.current(node.title);
  }, []);

  const handleNodeElementEnter = useCallback((nodeId: string) => {
    const node = nodeByIdRef.current.get(nodeId);
    if (node && nodeId !== selectedNodeIdRef.current) {
      handleNodeHoverRef.current(node);
    }
  }, []);

  const handleNodeElementLeave = useCallback((nodeId: string) => {
    if (!isMobileRef.current && nodeId !== selectedNodeIdRef.current) {
      setHoveredNode(null);
      setHoveredNodeId(null);
    }
  }, []);

  // ~565 labels, each positioned by walking the timeline intervals; only the
  // zoom level and the year range change them, not scrolling.
  const timelineLabels = useMemo(
    () =>
      getTimelineYears(TIMELINE_MIN_YEAR, timelineMaxYear).map((year) => (
        <div
          key={year}
          className="absolute text-sm text-gray-600 font-mono whitespace-nowrap"
          style={{
            left: `calc(${calculateXPosition(year, TIMELINE_MIN_YEAR, PADDING, YEAR_WIDTH)}px * var(--tree-zoom))`,
            transform: "translateX(-50%)",
            top: "16px",
            fontSize:
              treeZoomLevel <= 0.12
                ? "9px"
                : treeZoomLevel <= 0.4
                  ? "11px"
                  : undefined,
            textDecorationLine: "none",
            WebkitTextDecorationLine: "none",
            textDecoration: "none",
            WebkitUserSelect: "none",
            userSelect: "none",
            WebkitTouchCallout: "none",
          }}
        >
          <span style={{ pointerEvents: "none", display: "inline-block" }}>
            {year < 0 && treeZoomLevel <= 0.4 ? (
              <>
                <span style={{ display: "block" }}>{Math.abs(year)}</span>
                <span
                  style={{
                    display: "block",
                    fontSize: treeZoomLevel <= 0.12 ? "8px" : "9px",
                    lineHeight: 1,
                  }}
                >
                  BCE
                </span>
              </>
            ) : (
              formatYear(year)
            )}
          </span>
        </div>
      )),
    [timelineMaxYear, treeZoomLevel, formatYear]
  );

  // 4. Optimize initial render
  if (!isClient) {
    return null;
  }

  const zoomPercent = Math.round(treeZoomLevel * 100);
  const activeTooltipNodeId = selectedNodeId || hoveredNode?.id;

  // 5. Defer non-critical UI elements
  return (
    <div className="h-screen bg-yellow-50">
      {/* Defer loading of controls until after main content */}
      {!isLoading && (
        <div
          className="fixed top-16 right-4 flex flex-col items-end gap-4"
          style={{ zIndex: 1000 }}
        >
          <Suspense fallback={null}>
            <div
              ref={searchBoxContainerRef}
              className="bg-transparent md:bg-white/80 md:backdrop-blur md:border md:border-black md:rounded-none md:shadow-md md:p-4 relative z-30"
              style={{ overscrollBehavior: 'contain' }}
            >
              <DynamicSearchBox
                onSearch={handleSearch}
                results={searchResults}
                onSelectResult={handleSelectResult}
              />
            </div>
            <div
              ref={filterBoxContainerRef}
              className="bg-transparent md:bg-white/80 md:backdrop-blur md:border md:border-black md:rounded-none md:shadow-md md:p-4 relative z-20"
              style={{ overscrollBehavior: 'contain' }}
            >
              <DynamicFilterBox
                filters={filters}
                onFilterChange={setFilters}
                availableFilters={getAvailableFilters}
              />
            </div>
          </Suspense>
        </div>
      )}

      <div
        ref={horizontalScrollContainerRef}
        className="overflow-x-auto overflow-y-auto h-[100dvh] bg-yellow-50"
        style={{ 
          overscrollBehavior: "none",
          touchAction: isTouchDevice ? "pan-x pan-y" : "pan-x pan-y pinch-zoom",
          WebkitOverflowScrolling: "touch",
          WebkitTapHighlightColor: "transparent",
          scrollbarWidth: "thin",   // Show thin scrollbar in Firefox
          scrollbarColor: "#91B4C5 #fefce8", // Thumb and track colors
          position: 'relative',
          zIndex: 20 // Higher than minimap's z-index of 10
        }}
        onMouseDown={handleMouseDown}
      >
        <div
          ref={treeShellRef}
          style={{
            ["--tree-zoom" as string]: treeZoomLevel,
            width: `calc(${containerWidth}px * var(--tree-zoom))`,
            minHeight: `max(${containerDimensions.height}px, calc(${TIMELINE_HEIGHT}px + ${totalHeight}px * var(--tree-zoom)))`,
            position: "relative",
          }}
        >
          <div
            className="h-12 bg-yellow-50 border-b timeline flex-shrink-0"
            data-no-tree-zoom="true"
            style={{
              width: `calc(${containerWidth}px * var(--tree-zoom))`,
              zIndex: 100,
              position: "sticky",
              top: 0,
              minHeight: isMobile ? "48px" : undefined,
              maxHeight: isMobile ? "48px" : undefined,
              overflow: isMobile ? "hidden" : undefined,
              touchAction: "none",
            }}
          >
            <div className="relative" style={{ width: "100%", height: "100%" }}>
              {timelineLabels}
            </div>
          </div>

          <div
            data-no-tree-zoom="true"
            style={{
              position: "absolute",
              top: `${TIMELINE_HEIGHT}px`,
              left: 0,
              width: `calc(${containerWidth}px * var(--tree-zoom))`,
              zIndex: 50,
            }}
          >
            <IntroBox
              nodeCount={data.nodes.length}
              linkCount={data.links.length}
            />
          </div>

          <div
            ref={scrollBoundsRef}
            style={{
              width: `${zoomedTreeWidth}px`,
              height: `${zoomedTreeHeight}px`,
              overflow: "hidden",
            }}
          >
            <div
              ref={scaleWrapperRef}
              style={{
                width: `${containerWidth}px`,
                minHeight: `${totalHeight}px`,
                transform: `scale(${treeZoomLevel})`,
                transformOrigin: "top left",
                willChange: "transform",
                backfaceVisibility: "hidden",
              }}
            >
              <div
                style={{
                  width: "100%",
                  height: `${totalHeight}px`,
                  position: "relative",
                  marginBottom: "64px",
                  willChange: "transform",
                  backfaceVisibility: "hidden",
                }}
              >
                {/* SVG connections */}
                <svg
                  className="absolute"
                  viewBox={`${connectionsSvgBox.left} ${connectionsSvgBox.top} ${connectionsSvgBox.width} ${connectionsSvgBox.height}`}
                  style={{
                    left: connectionsSvgBox.left,
                    top: connectionsSvgBox.top,
                    width: connectionsSvgBox.width,
                    height: connectionsSvgBox.height,
                    zIndex: 1,
                  }}
                >
                  {visibleConnections.map((link) => {
                    const sourceNode = nodeById.get(link.source);
                    const targetNode = nodeById.get(link.target);

                    if (!sourceNode || !targetNode) return null;

                    const linkIndex =
                      linkIndexByIdentity.get(`${link.source}|${link.target}|${link.type}`) ?? -1;

                    return (
                      <CurvedConnections
                        // Keyed by identity, not position in the visible list:
                        // a positional key remounted every later connection
                        // whenever one scrolled into view.
                        key={`connection-${link.source}-${link.target}-${link.type}`}
                        linkIndex={linkIndex}
                        sourceX={getXPosition(sourceNode.year)}
                        sourceY={sourceNode.y || 150}
                        targetX={getXPosition(targetNode.year)}
                        targetY={targetNode.y || 150}
                        connectionType={link.type}
                        isHighlighted={shouldHighlightLink(link, linkIndex)}
                        opacity={getLinkOpacity(link)}
                        onHoverChange={handleConnectionHover}
                        sourceTitle={sourceNode.title}
                        targetTitle={targetNode.title}
                        details={techDetails?.links[linkDetailsKey(link)]?.details}
                        isSelected={selectedLinkKey === getLinkKey(link)}
                        onSelect={handleConnectionSelect}
                        onDeselect={handleConnectionDeselect}
                        onNodeClick={handleConnectionNodeClick}
                      />
                    );
                  })}
                </svg>

                {/* Nodes */}
                <div className="relative" style={{ zIndex: 10 }}>
                  {visibleNodes.map((node) => {
                    return (
                      <BrutalistNode
                        key={node.id}
                        node={node}
                        isSelected={node.id === selectedNodeId}
                        isAdjacent={adjacentNodeIds.has(node.id)}
                        onClick={handleNodeElementClick}
                        onMouseEnter={handleNodeElementEnter}
                        onMouseLeave={handleNodeElementLeave}
                        width={NODE_WIDTH}
                        style={{
                          position: "absolute",
                          left: `${getXPosition(node.year)}px`,
                          top: `${node.y}px`,
                          opacity: getNodeOpacity(node),
                          transition: "opacity 0.2s ease-in-out",
                        }}
                        showImages={showImages}
                      />
                    );
                  })}
                </div>

                {/* Tooltips */}
                <div className="relative" style={{ zIndex: 100 }}>
                  {visibleNodes.map((baseLoopNode) => {
                    if (activeTooltipNodeId !== baseLoopNode.id) return null;

                    const nodeDetails = techDetails?.nodes[baseLoopNode.id];
                    const node = nodeDetails ? { ...baseLoopNode, ...nodeDetails } : baseLoopNode;

                    if (hoveredNode?.id === baseLoopNode.id || selectedNodeId === baseLoopNode.id) {
                      return (
                        <div
                          key={`tooltip-${node.id}`}
                          className="absolute bg-white border border-black rounded-none p-3 shadow-md node-tooltip"
                          data-no-tree-zoom="true"
                          style={{
                            left: `${getXPosition(node.year)}px`,
                            top: `${(node.y ?? 0) + (showImages ? 100 : 25)}px`,
                            transform: "translate(-50%, 0)",
                            width: "14rem",
                            zIndex: 100,
                          }}
                          onClick={(e) => e.stopPropagation()}
                          onMouseEnter={() => {
                            setHoveredNode(node);
                            setHoveredNodeId(node.id);
                          }}
                          onMouseLeave={() => {
                            if (selectedNodeId !== node.id) {
                              setHoveredNode(null);
                              setHoveredNodeId(null);
                            }
                          }}
                        >
                          <p className="text-xs mb-1">
                            <strong>Date:</strong> {formatYear(node.year)}
                            {node.dateDetails && ` – ${node.dateDetails}`}
                          </p>
                          {(() => {
                            // "unknown" alongside names marks an uncertain
                            // attribution; it isn't a person, so it doesn't
                            // count toward the plural.
                            const named = (node.inventors ?? []).filter(
                              (inv: string) => inv !== "unknown"
                            );
                            if (named.length === 0) return null;
                            const plural = named.length > 1 ? "s" : "";
                            return (
                              <p className="text-xs mb-1">
                                <strong>
                                  {node.type === "Discovery"
                                    ? `Discoverer${plural}`
                                    : `Inventor${plural}`}
                                  :
                                </strong>{" "}
                                {node.inventors?.includes("unknown")
                                  ? `possibly ${named.join(", ")}`
                                  : named.join(", ")}
                              </p>
                            );
                          })()}
                          {node.organizations &&
                            node.organizations.length > 0 && (
                              <p className="text-xs mb-1">
                                <strong>
                                  {node.organizations.length > 1
                                    ? "Organizations"
                                    : "Organization"}
                                  :
                                </strong>{" "}
                                {node.organizations.join(", ")}
                              </p>
                            )}
                          {node.formattedLocation && (
                            <p className="text-xs mb-1">
                              <strong>Location:</strong> {cleanLocationForTooltip(node.formattedLocation)}
                            </p>
                          )}
                          {node.recognition && node.recognition.length > 0 && (
                            <p className="text-xs mb-1">
                              <strong>Recognition:</strong>{" "}
                              {formatRecognition(node.recognition)}
                            </p>
                          )}
                          {node.details && (
                            <p className="text-xs mb-2">{node.details}</p>
                          )}

                          {node.naturalOrigin && (
                            <p className="text-xs mb-1">
                              <strong>Natural origin:</strong>{" "}
                              <span style={{ color: "#2e7d32" }}>
                                {node.naturalOrigin}
                              </span>
                            </p>
                          )}

                          {/* Independent inventions elsewhere. A property of the
                              node rather than a relationship, so it sits above
                              the edge lists. Where both traditions merit their
                              own node, an "Independently invented" connection is
                              used instead and shows up below. */}
                          {node.independentInnovations &&
                            node.independentInnovations.length > 0 && (
                              <div className="text-xs mb-1">
                                <strong>
                                  Independent invention
                                  {node.independentInnovations.length > 1
                                    ? "s"
                                    : ""}
                                  :
                                </strong>
                                <div className="ml-2">
                                  {node.independentInnovations.map(
                                    (entry: IndependentInnovation) => {
                                      // Same convention as the node's own inventor
                                      // line: an "unknown" entry alongside a name
                                      // means the attribution is uncertain.
                                      const named = (entry.inventors ?? []).filter(
                                        (inv) => inv !== "unknown"
                                      );
                                      const people = named.length
                                        ? (entry.inventors ?? []).includes("unknown")
                                          ? `possibly ${named.join(", ")}`
                                          : named.join(", ")
                                        : "";

                                      // City is folded into formattedLocation upstream.
                                      const summary = [
                                        people,
                                        (entry.organizations ?? []).join(", "),
                                        cleanLocationForTooltip(entry.formattedLocation),
                                        formatYear(entry.year),
                                      ]
                                        .filter(Boolean)
                                        .join(", ");

                                      return (
                                        <div
                                          key={`independent-${entry.id}`}
                                          className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                        >
                                          <span className="flex-shrink-0">•</span>
                                          <span className="break-words">
                                            {summary}
                                          </span>
                                          {entry.details &&
                                            (entry.detailsSource ? (
                                              <a
                                                href={entry.detailsSource}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-gray-500 hover:text-gray-700 cursor-help"
                                                title={`${entry.details} (click for source)`}
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                <Info className="h-3 w-3" />
                                              </a>
                                            ) : (
                                              <span
                                                className="text-gray-500 cursor-help"
                                                title={entry.details}
                                              >
                                                <Info className="h-3 w-3" />
                                              </span>
                                            ))}
                                        </div>
                                      );
                                    }
                                  )}
                                </div>
                              </div>
                            )}

                          {/* Updated connections section */}
                          {(() => {
                            const { ancestors, children, replaced, replacedBy, independentlyInvented, concurrentDevelopment } = getNodeConnections(
                              node.id
                            );
                            return (
                              <>
                                {ancestors.length > 0 && (
                                  <div className="text-xs mb-1">
                                    <strong>Built upon:</strong>
                                    <div className="ml-2">
                                      {ancestors.map((item, index: number) => {
                                        const ancestor = item.node;
                                        const link = item.link;
                                        const suffix = link?.type === "Speculative" ? " (possibly)" : "";
                                        
                                        return (
                                          <div
                                            key={`ancestor-${node.id}-${ancestor.id}-${index}`}
                                            className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                          >
                                            <span className="flex-shrink-0">•</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleNodeClick(ancestor.title, true);
                                              }}
                                              className="text-blue-600 hover:text-blue-800 underline cursor-pointer break-words text-left"
                                              type="button"
                                            >
                                              {ancestor.title}{suffix}
                                            </button>
                                            {link.details && (
                                              link.detailsSource ? (
                                                <a
                                                  href={link.detailsSource}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-gray-500 hover:text-gray-700 cursor-help"
                                                  title={`${link.details} (click for source)`}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </a>
                                              ) : (
                                                <span
                                                  className="text-gray-500 cursor-help"
                                                  title={link.details}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </span>
                                              )
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {children.length > 0 && (
                                  <div className="text-xs mb-1">
                                    <strong>Led to:</strong>
                                    <div className="ml-2">
                                      {children.map((item, index: number) => {
                                        const child = item.node;
                                        const link = item.link;
                                        const suffix = link?.type === "Speculative" ? " (possibly)" : "";
                                        
                                        return (
                                          <div
                                            key={`child-${node.id}-${child.id}-${index}`}
                                            className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                          >
                                            <span className="flex-shrink-0">•</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleNodeClick(child.title, true);
                                              }}
                                              className="text-blue-600 hover:text-blue-800 underline cursor-pointer break-words text-left"
                                              type="button"
                                            >
                                              {child.title}{suffix}
                                            </button>
                                            {link.details && (
                                              link.detailsSource ? (
                                                <a
                                                  href={link.detailsSource}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-gray-500 hover:text-gray-700 cursor-help"
                                                  title={`${link.details} (click for source)`}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </a>
                                              ) : (
                                                <span
                                                  className="text-gray-500 cursor-help"
                                                  title={link.details}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </span>
                                              )
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {replaced.length > 0 && (
                                  <div className="text-xs mb-1">
                                    <strong>Replaced:</strong>
                                    <div className="ml-2">
                                      {replaced.map((item, index: number) => {
                                        const replacedNode = item.node;
                                        const link = item.link;
                                        
                                        return (
                                          <div
                                            key={`replaced-${node.id}-${replacedNode.id}-${index}`}
                                            className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                          >
                                            <span className="flex-shrink-0">•</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleNodeClick(replacedNode.title, true);
                                              }}
                                              className="text-blue-600 hover:text-blue-800 underline cursor-pointer break-words text-left"
                                              type="button"
                                            >
                                              {replacedNode.title}
                                            </button>
                                            {link.details && (
                                              link.detailsSource ? (
                                                <a
                                                  href={link.detailsSource}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-gray-500 hover:text-gray-700 cursor-help"
                                                  title={`${link.details} (click for source)`}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </a>
                                              ) : (
                                                <span
                                                  className="text-gray-500 cursor-help"
                                                  title={link.details}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </span>
                                              )
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {independentlyInvented.length > 0 && (
                                  <div className="text-xs mb-1">
                                    <strong>Independently invented from:</strong>
                                    <div className="ml-2">
                                      {independentlyInvented.map((item, index: number) => {
                                        const connectedNode = item.node;
                                        const link = item.link;
                                        
                                        return (
                                          <div
                                            key={`independent-${connectedNode.id}-${index}`}
                                            className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                          >
                                            <span className="flex-shrink-0">•</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleNodeClick(connectedNode.title, true);
                                              }}
                                              className="text-blue-600 hover:text-blue-800 underline cursor-pointer break-words text-left"
                                              type="button"
                                            >
                                              {connectedNode.title}
                                            </button>
                                            {link.details && (
                                              link.detailsSource ? (
                                                <a
                                                  href={link.detailsSource}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-gray-500 hover:text-gray-700 cursor-help"
                                                  title={`${link.details} (click for source)`}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </a>
                                              ) : (
                                                <span
                                                  className="text-gray-500 cursor-help"
                                                  title={link.details}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </span>
                                              )
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {concurrentDevelopment.length > 0 && (
                                  <div className="text-xs mb-1">
                                    <strong>Developed concurrently with:</strong>
                                    <div className="ml-2">
                                      {concurrentDevelopment.map((item, index: number) => {
                                        const connectedNode = item.node;
                                        const link = item.link;
                                        
                                        return (
                                          <div
                                            key={`concurrent-${connectedNode.id}-${index}`}
                                            className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                          >
                                            <span className="flex-shrink-0">•</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleNodeClick(connectedNode.title, true);
                                              }}
                                              className="text-blue-600 hover:text-blue-800 underline cursor-pointer break-words text-left"
                                              type="button"
                                            >
                                              {connectedNode.title}
                                            </button>
                                            {link.details && (
                                              link.detailsSource ? (
                                                <a
                                                  href={link.detailsSource}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-gray-500 hover:text-gray-700 cursor-help"
                                                  title={`${link.details} (click for source)`}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </a>
                                              ) : (
                                                <span
                                                  className="text-gray-500 cursor-help"
                                                  title={link.details}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </span>
                                              )
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {replacedBy.length > 0 && (
                                  <div className="text-xs mb-1">
                                    <strong>Replaced by:</strong>
                                    <div className="ml-2">
                                      {replacedBy.map((item, index: number) => {
                                        const replacedByNode = item.node;
                                        const link = item.link;
                                        
                                        return (
                                          <div
                                            key={`replacedBy-${node.id}-${replacedByNode.id}-${index}`}
                                            className="grid grid-cols-[auto_1fr_auto] items-start gap-1"
                                          >
                                            <span className="flex-shrink-0">•</span>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleNodeClick(replacedByNode.title, true);
                                              }}
                                              className="text-blue-600 hover:text-blue-800 underline cursor-pointer break-words text-left"
                                              type="button"
                                            >
                                              {replacedByNode.title}
                                            </button>
                                            {link.details && (
                                              link.detailsSource ? (
                                                <a
                                                  href={link.detailsSource}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="text-gray-500 hover:text-gray-700 cursor-help"
                                                  title={`${link.details} (click for source)`}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </a>
                                              ) : (
                                                <span
                                                  className="text-gray-500 cursor-help"
                                                  title={link.details}
                                                >
                                                  <Info className="h-3 w-3" />
                                                </span>
                                              )
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </>
                            );
                          })()}

                          {node.subfields && node.subfields.length > 0 && (
                            <p className="text-xs mb-1">
                              <strong>
                                {node.subfields.length > 1 ? "Subfields" : "Subfield"}:
                              </strong>{" "}
                              {node.subfields.join(", ")}
                            </p>
                          )}

                          {(() => {
                            const nodeId = selectedNodeId || hoveredNode?.id;
                            if (!nodeId) return null;

                            if (isMobile) {
                              return node.wikipedia && (
                                <div className="text-xs mt-2">
                                  <div>
                                    View on{" "}
                                    <a
                                      href={node.wikipedia}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="text-blue-600 hover:underline cursor-pointer"
                                    >
                                      Wikipedia
                                    </a>
                                  </div>
                                </div>
                              );
                            }

                            const hasAncestors = data.links.some(
                              link => link.target === nodeId &&
                              !["Independently invented", "Concurrent development"].includes(link.type)
                            );
                            const hasDescendants = data.links.some(
                              link => link.source === nodeId &&
                              !["Independently invented", "Concurrent development"].includes(link.type)
                            );

                            return (
                              <div className="text-xs mt-2">
                                {(hasAncestors || hasDescendants) && (
                                  <div className="mb-1">
                                    {hasAncestors && hasDescendants ? (
                                      <>
                                        Highlight all{" "}
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const ancestors = getAllAncestors(nodeId);
                                            if (!selectedNodeId) {
                                              setSelectedNodeId(nodeId);
                                            }
                                            setHighlightedAncestors(ancestors);
                                            setHighlightedDescendants(new Set());
                                          }}
                                          className="text-blue-600 hover:underline cursor-pointer"
                                        >
                                          ancestors
                                        </button>
                                        {" / "}
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const descendants = getAllDescendants(nodeId);
                                            if (!selectedNodeId) {
                                              setSelectedNodeId(nodeId);
                                            }
                                            setHighlightedDescendants(descendants);
                                            setHighlightedAncestors(new Set());
                                          }}
                                          className="text-blue-600 hover:underline cursor-pointer"
                                        >
                                          descendants
                                        </button>
                                      </>
                                    ) : hasAncestors ? (
                                      <>
                                        Highlight all{" "}
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const ancestors = getAllAncestors(nodeId);
                                            if (!selectedNodeId) {
                                              setSelectedNodeId(nodeId);
                                            }
                                            setHighlightedAncestors(ancestors);
                                            setHighlightedDescendants(new Set());
                                          }}
                                          className="text-blue-600 hover:underline cursor-pointer"
                                        >
                                          ancestors
                                        </button>
                                      </>
                                    ) : (
                                      <>
                                        Highlight all{" "}
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const descendants = getAllDescendants(nodeId);
                                            if (!selectedNodeId) {
                                              setSelectedNodeId(nodeId);
                                            }
                                            setHighlightedDescendants(descendants);
                                            setHighlightedAncestors(new Set());
                                          }}
                                          className="text-blue-600 hover:underline cursor-pointer"
                                        >
                                          descendants
                                        </button>
                                      </>
                                    )}
                                  </div>
                                )}

                                {node.wikipedia && (
                                  <div>
                                    View on{" "}
                                    <a
                                      href={node.wikipedia}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="text-blue-600 hover:underline cursor-pointer"
                                    >
                                      Wikipedia
                                    </a>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      );
                    }
                    return null;
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
        {/* Minimap - Conditionally render based on data? Or leave as is? */}
        {data.nodes.length > 0 && (
          <div 
            className="fixed left-0 right-0 z-10 h-16 bg-yellow-50"
            style={{
              bottom: '0px',
              position: 'fixed',
              width: '100%'
            }}
          >
            <TechTreeMinimap
              nodes={minimapNodes}
              containerWidth={containerWidth}
              parentContainerWidth={containerDimensions.width} // Pass the viewer's width
              totalHeight={totalHeight}
              viewportWidth={containerDimensions.width / treeZoomLevel}
              viewportHeight={containerDimensions.height / treeZoomLevel}
              scrollContainerRef={horizontalScrollContainerRef}
              zoom={treeZoomLevel}
              pinchingRef={isPinchingRef}
              onViewportChange={handleViewportChange}
              filteredNodeIds={filteredNodeIds}
              selectedNodeId={selectedNodeId}
              hoveredNodeId={hoveredNodeId}
              selectedConnectionNodeIds={selectedConnectionNodeIds}
              adjacentNodeIds={adjacentNodeIds}
              highlightedAncestors={highlightedAncestors}
              highlightedDescendants={highlightedDescendants}
            />
          </div>
        )}
      </div>
      {/* Only render debug overlay in development mode */}
      {process.env.NODE_ENV === 'development' && showDebugOverlay && (
        <DebugOverlay
          viewport={visibleViewport}
          scrollPosition={{
            left: horizontalScrollContainerRef.current?.scrollLeft ?? 0,
            top: horizontalScrollContainerRef.current?.scrollTop ?? 0,
          }}
          totalNodes={data.nodes.length}
          visibleNodes={visibleElements.visibleNodes.length}
          strictlyVisibleNodes={strictlyVisibleNodes.length}
          totalConnections={data.links.length}
          visibleConnections={visibleElements.visibleConnections.length}
          nodeVisibleConnections={visibleElements.nodeVisibleConnections}
          stickyVisibleConnections={visibleElements.stickyVisibleConnections}
          invisibleViewportConnections={visibleElements.invisibleViewportConnections}
          nodeBuffer={nodeViewportBuffer}
          onClose={() => setShowDebugOverlay(false)}
        />
      )}
      {loadError && (
        <div className="fixed inset-0 z-40 flex items-center justify-center pointer-events-none">
          <div className="pointer-events-auto bg-white border border-black p-4 text-sm font-mono text-center shadow-md">
            <p className="mb-2">Couldn&apos;t load the tech tree.</p>
            <button
              type="button"
              className="underline"
              onClick={() => window.location.reload()}
            >
              Try again
            </button>
          </div>
        </div>
      )}
      {/* Jump to Nearest Tech Button - Update the condition */}
      {isJumpButtonShown && (
        <button
          ref={jumpButtonRef}
          onClick={handleJumpToNearest}
          className="fixed bottom-20 left-1/2 transform -translate-x-1/2 z-20 px-4 py-2 bg-transparent rounded text-sm transition-colors duration-150"
          style={{
             color: '#91B4C5',
             borderColor: 'transparent',
             borderWidth: '0px',
             backdropFilter: 'blur(2px)', 
          }}
        >
          Jump to nearest tech
        </button>
      )}
      {/* Desktop zoom controls */}
      {hasFinePointer && !isLoading && (
        <div className="fixed bottom-20 right-16 z-30 -translate-y-1 font-mono">
          <div className="flex items-center overflow-hidden border border-[#91B4C5] bg-white/80 backdrop-blur">
            <button
              type="button"
              className="px-2 py-1 text-xs text-[#91B4C5] transition-colors hover:bg-[#91B4C5]/10 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={treeZoomLevel <= MIN_TREE_ZOOM}
              onClick={() => stepZoom(-1)}
              aria-label="Zoom out"
            >
              -
            </button>
            <button
              type="button"
              className="min-w-[3.75rem] border-l border-r border-[#91B4C5] px-2 py-1 text-[11px] text-[#91B4C5] transition-colors hover:bg-[#91B4C5]/10"
              onClick={() => updateZoom(1, getViewportAnchor())}
              title="Reset zoom"
              aria-label={`Zoom ${zoomPercent}%, reset to 100%`}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="px-2 py-1 text-xs text-[#91B4C5] transition-colors hover:bg-[#91B4C5]/10 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={treeZoomLevel >= MAX_TREE_ZOOM}
              onClick={() => stepZoom(1)}
              aria-label="Zoom in"
            >
              +
            </button>
          </div>
        </div>
      )}
      {/* Settings Button and Menu */}
      <div ref={settingsControlsRef} className="fixed bottom-20 right-4 z-30">
        <button
          type="button"
          className="settings-button p-2 text-[#91B4C5] hover:text-[#6B98AE] transition-colors"
          onClick={() => setShowSettingsMenu((prev) => !prev)}
          style={{ overscrollBehavior: 'contain' }}
          aria-label="Display settings"
          aria-expanded={showSettingsMenu}
        >
          <svg 
            xmlns="http://www.w3.org/2000/svg" 
            width="20" 
            height="20" 
            viewBox="0 0 24 24" 
            fill="none" 
            stroke="currentColor" 
            strokeWidth="2" 
            strokeLinecap="round" 
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
        </button>

        {showSettingsMenu && (
          <div 
            ref={settingsMenuRef}
            className="absolute bottom-full right-0 mb-2 bg-white/80 backdrop-blur border border-[#91B4C5] p-4 min-w-[200px] font-mono"
          >
            <div className="space-y-6">
              {/* Connections Mode */}
              <div>
                <div className="text-xs uppercase tracking-wider text-[#91B4C5] mb-3">Display options</div>
                <div className="space-y-4">
                  {hasFinePointer && (
                    <div>
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-sm">Zoom</span>
                        <div className="flex items-center border border-[#91B4C5]">
                          <button
                            type="button"
                            className="px-2 py-1 text-xs text-[#91B4C5] transition-colors hover:bg-[#91B4C5]/10 disabled:cursor-not-allowed disabled:opacity-40"
                            disabled={treeZoomLevel <= MIN_TREE_ZOOM}
                            onClick={() => stepZoom(-1)}
                            aria-label="Zoom out"
                          >
                            -
                          </button>
                          <button
                            type="button"
                            className="border-l border-r border-[#91B4C5] px-3 py-1 text-xs text-[#91B4C5] transition-colors hover:bg-[#91B4C5]/10"
                            onClick={() => updateZoom(1, getViewportAnchor())}
                            title="Reset zoom"
                            aria-label={`Zoom ${zoomPercent}%, reset to 100%`}
                          >
                            {zoomPercent}%
                          </button>
                          <button
                            type="button"
                            className="px-2 py-1 text-xs text-[#91B4C5] transition-colors hover:bg-[#91B4C5]/10 disabled:cursor-not-allowed disabled:opacity-40"
                            disabled={treeZoomLevel >= MAX_TREE_ZOOM}
                            onClick={() => stepZoom(1)}
                            aria-label="Zoom in"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="mt-2 text-right text-xs text-[#91B4C5]">
                        Cmd/Ctrl + wheel or +/- to zoom
                      </div>
                    </div>
                  )}

                  <div>
                  <div className="flex items-center justify-between">
                  <span className="text-sm">Connections</span>
                  <div className="flex border border-[#91B4C5] ml-4">
                    <button
                      className={`px-2 py-1 text-xs transition-colors ${
                        connectionMode === 'all' 
                          ? 'bg-[#91B4C5] text-white' 
                          : 'bg-transparent text-[#91B4C5] hover:bg-[#91B4C5]/10'
                      }`}
                      onClick={() => setConnectionMode('all')}
                      aria-pressed={connectionMode === 'all'}
                    >
                      All
                    </button>
                    <button
                      className={`px-2 py-1 text-xs transition-colors border-l border-r border-[#91B4C5] ${
                        connectionMode === 'optimized' 
                          ? 'bg-[#91B4C5] text-white' 
                          : 'bg-transparent text-[#91B4C5] hover:bg-[#91B4C5]/10'
                      }`}
                      onClick={() => setConnectionMode('optimized')}
                      aria-pressed={connectionMode === 'optimized'}
                    >
                      Optimized
                    </button>
                    <button
                      className={`px-2 py-1 text-xs transition-colors ${
                        connectionMode === 'minimal' 
                          ? 'bg-[#91B4C5] text-white' 
                          : 'bg-transparent text-[#91B4C5] hover:bg-[#91B4C5]/10'
                      }`}
                      onClick={() => setConnectionMode('minimal')}
                      aria-pressed={connectionMode === 'minimal'}
                    >
                      Minimal
                    </button>
                  </div>
                  </div>
                  {connectionMode === 'optimized' && (
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        className="text-xs text-[#91B4C5] hover:text-[#6B98AE] transition-colors"
                        onClick={resetVisibleConnections}
                      >
                        Reset visible connections
                      </button>
                    </div>
                  )}
                  </div>
                </div>
              </div>

              {/* Images Toggle */}
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-sm">Images</span>
                  <div className="flex items-center space-x-3 ml-4">
                    <span className="text-xs text-[#91B4C5]">Hide</span>
                    <button
                      className={`w-8 h-4 relative transition-colors ${
                        showImages ? 'bg-[#91B4C5]' : 'bg-[#91B4C5]/20'
                      }`}
                      onClick={() => setShowImages(!showImages)}
                      role="switch"
                      aria-checked={showImages}
                      aria-label="Show images"
                    >
                      <div className={`absolute w-3 h-3 top-0.5 transition-transform ${
                        showImages ? 'left-4' : 'left-0.5'
                      } bg-white`} />
                    </button>
                    <span className="text-xs text-[#91B4C5]">Show</span>
                  </div>
                </div>
              </div>

              {/* "Go back to top left" Button */}
              <div>
                <div className="flex items-center justify-between">
                  <button
                    className="text-xs text-[#91B4C5] hover:text-[#6B98AE] transition-colors"
                    onClick={() => {
                      resetView();
                      setShowSettingsMenu(false);
                    }}
                  >
                    Go back to top left
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// 6. Export with memo to prevent unnecessary re-renders
export default memo(TechTreeViewer);

// 7. Keep the NoSSR wrapper
export const TechTreeViewerNoSSR = dynamic(
  () => Promise.resolve(memo(TechTreeViewer)),
  {
    ssr: false,
  }
);
