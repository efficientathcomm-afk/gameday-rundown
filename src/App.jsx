import React, { useState, useEffect, useMemo, useRef } from 'react';
import { initializeApp, getApps } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import {
  getFirestore,
  doc,
  setDoc,
  updateDoc,
  getDoc,
  getDocs,
  onSnapshot,
  collection,
  collectionGroup,
  writeBatch
} from 'firebase/firestore';
import {
  Mic,
  Tv,
  Radio,
  Volume2,
  Lightbulb,
  Play,
  CheckCircle2,
  RotateCcw,
  Plus,
  Edit3,
  Trash2,
  ChevronUp,
  ChevronDown,
  ShieldAlert,
  Layers,
  X,
  ArrowRight,
  Users,
  Send,
  BellRing,
  BookOpen,
  Smartphone,
  Music,
  Monitor,
  Headphones,
  Check,
  Search,
  Sparkles,
  AlertTriangle,
  Upload,
  UserPlus,
  ArrowLeftRight,
  ListChecks,
  Cloud,
  CloudOff,
  LogOut,
  BarChart3,
  Timer,
  Palette
} from 'lucide-react';

// Firebase Initialization (using provided project config, with environment override fallback)
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyDjSL8uKSUElhTk6K3LICmrCCSYXO3Agos",
  authDomain: "gameday-run-of-show.firebaseapp.com",
  projectId: "gameday-run-of-show",
  storageBucket: "gameday-run-of-show.firebasestorage.app",
  messagingSenderId: "74878770581",
  appId: "1:74878770581:web:110b603a6457cccd8a6a9c",
  measurementId: "G-RCYTKW4QC4"
};

const resolvedFirebaseConfig =
  typeof __firebase_config !== 'undefined' && __firebase_config
    ? JSON.parse(__firebase_config)
    : DEFAULT_FIREBASE_CONFIG;

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(resolvedFirebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);
const appId = typeof __app_id !== 'undefined' ? __app_id : 'gameday-run-of-show';

// Safe localStorage Offline Cache Helpers (Dead-Spot Resilience)
const CACHE_PREFIX = 'gros_cache_v1_';
const readLocalCache = (key, fallback) => {
  try {
    const raw = window.localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};
const writeLocalCache = (key, value) => {
  try {
    window.localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
};

// Firestore Hierarchy Helpers: venues -> sports -> games -> cues (eliminates shows_index races)
const slugifyPathSegment = (value, fallback = 'default') => {
  const cleaned = String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
};

const getGameHierarchyRefs = (gameLike) => {
  const venueName = gameLike?.venue || 'Default Venue';
  const sportName = gameLike?.sport || 'Basketball';
  const venueId = gameLike?.venueId || slugifyPathSegment(venueName, 'default-venue');
  const sportId = gameLike?.sportId || slugifyPathSegment(sportName, 'basketball');
  const gameId = gameLike?.id;

  const venueRef = doc(db, 'artifacts', appId, 'public', 'data', 'venues', venueId);
  const sportRef = doc(db, 'artifacts', appId, 'public', 'data', 'venues', venueId, 'sports', sportId);
  const gameRef = doc(
    db,
    'artifacts',
    appId,
    'public',
    'data',
    'venues',
    venueId,
    'sports',
    sportId,
    'games',
    gameId
  );
  const cuesColRef = collection(
    db,
    'artifacts',
    appId,
    'public',
    'data',
    'venues',
    venueId,
    'sports',
    sportId,
    'games',
    gameId,
    'cues'
  );
  const liveStateRef = doc(
    db,
    'artifacts',
    appId,
    'public',
    'data',
    'venues',
    venueId,
    'sports',
    sportId,
    'games',
    gameId,
    'liveState',
    'current'
  );
  return { venueId, sportId, venueName, sportName, gameId, venueRef, sportRef, gameRef, cuesColRef, liveStateRef };
};

const commitHierarchyBatchOps = async (ops) => {
  const CHUNK_SIZE = 400; // Firestore limit is 500 ops/batch
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    ops.slice(i, i + CHUNK_SIZE).forEach((fn) => fn(batch));
    await batch.commit();
  }
};

const writeGameToHierarchy = async (gameObj, { includeCues = true, removedCueIds = [] } = {}) => {
  if (!gameObj?.id) return;
  const refs = getGameHierarchyRefs(gameObj);
  const nowIso = new Date().toISOString();
  const { cues = [], ...gameMeta } = gameObj;
  const ops = [
    (batch) =>
      batch.set(
        refs.venueRef,
        { id: refs.venueId, name: refs.venueName, updatedAt: nowIso },
        { merge: true }
      ),
    (batch) =>
      batch.set(
        refs.sportRef,
        { id: refs.sportId, name: refs.sportName, venueId: refs.venueId, updatedAt: nowIso },
        { merge: true }
      ),
    (batch) =>
      batch.set(
        refs.gameRef,
        {
          ...gameMeta,
          venueId: refs.venueId,
          sportId: refs.sportId,
          cueCount: Array.isArray(cues) ? cues.length : 0,
          schemaVersion: 2,
          updatedAt: nowIso
        },
        { merge: true }
      )
  ];

  if (includeCues && Array.isArray(cues)) {
    cues.forEach((cue, idx) => {
      if (!cue?.id) return;
      const cueRef = doc(refs.cuesColRef, cue.id);
      ops.push((batch) =>
        batch.set(cueRef, { ...cue, id: cue.id, orderIndex: idx, updatedAt: nowIso }, { merge: true })
      );
    });
  }

  if (Array.isArray(removedCueIds) && removedCueIds.length > 0) {
    removedCueIds.forEach((cueId) => {
      if (!cueId) return;
      ops.push((batch) => batch.delete(doc(refs.cuesColRef, cueId)));
    });
  }

  await commitHierarchyBatchOps(ops);
  return refs;
};


// Abbreviation Expanders for Spoken PA Delivery
const POS_MAP = {
  G: 'Guard',
  PG: 'Point Guard',
  SG: 'Shooting Guard',
  F: 'Forward',
  SF: 'Small Forward',
  PF: 'Power Forward',
  C: 'Center',
  'G/F': 'Guard/Forward',
  'F/G': 'Guard/Forward',
  'F/C': 'Forward/Center',
  'C/F': 'Forward/Center'
};

const CLASS_MAP = {
  FR: 'Freshman',
  'FR.': 'Freshman',
  FRESHMAN: 'Freshman',
  FY: 'First-Year',
  SO: 'Sophomore',
  'SO.': 'Sophomore',
  SOPHOMORE: 'Sophomore',
  JR: 'Junior',
  'JR.': 'Junior',
  JUNIOR: 'Junior',
  SR: 'Senior',
  'SR.': 'Senior',
  SENIOR: 'Senior',
  GR: 'Graduate Student',
  'GR.': 'Graduate Student',
  GRAD: 'Graduate Student',
  '5TH': 'Fifth-Year Senior'
};

const STATE_MAP = {
  'Pa.': 'Pennsylvania',
  PA: 'Pennsylvania',
  'Md.': 'Maryland',
  MD: 'Maryland',
  'N.J.': 'New Jersey',
  NJ: 'New Jersey',
  'Va.': 'Virginia',
  VA: 'Virginia',
  'N.Y.': 'New York',
  NY: 'New York',
  'Del.': 'Delaware',
  DE: 'Delaware',
  'Mass.': 'Massachusetts',
  MA: 'Massachusetts',
  'Conn.': 'Connecticut',
  CT: 'Connecticut',
  'N.C.': 'North Carolina',
  NC: 'North Carolina',
  'S.C.': 'South Carolina',
  SC: 'South Carolina',
  'Fla.': 'Florida',
  FL: 'Florida',
  'Ill.': 'Illinois',
  IL: 'Illinois',
  'Mich.': 'Michigan',
  MI: 'Michigan',
  'Minn.': 'Minnesota',
  MN: 'Minnesota',
  'Wis.': 'Wisconsin',
  WI: 'Wisconsin',
  'Ind.': 'Indiana',
  IN: 'Indiana',
  'Calif.': 'California',
  CA: 'California',
  'Tex.': 'Texas',
  TX: 'Texas',
  'D.C.': 'Washington, D.C.',
  DC: 'Washington, D.C.',
  Ohio: 'Ohio',
  OH: 'Ohio'
};

function expandHeight(ht) {
  if (!ht) return '';
  const cleaned = ht.trim().replace(/['"]/g, '-');
  const match = cleaned.match(/^(\d+)[-–](\d+)$/);
  if (match) {
    return `${match[1]}-foot-${match[2]}`;
  }
  return ht;
}

function expandHometown(hometown) {
  if (!hometown) return '';
  let result = hometown.trim();
  Object.entries(STATE_MAP).forEach(([abbr, full]) => {
    const escaped = abbr.replace(/\./g, '\\.');
    const regex = new RegExp(`(,\\s*)${escaped}$`, 'i');
    if (regex.test(result)) {
      result = result.replace(regex, `$1${full}`);
    }
  });
  return result;
}

function expandPosition(pos) {
  if (!pos) return '';
  return POS_MAP[pos.trim().toUpperCase()] || pos;
}

function expandClassYear(yr) {
  if (!yr) return '';
  return CLASS_MAP[yr.trim().toUpperCase()] || yr;
}

function parseRosterText(rawText, prefix = 'imp') {
  if (!rawText || !rawText.trim()) return [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed = [];
  lines.forEach((line, idx) => {
    const delimiter = line.includes('\t') ? '\t' : line.includes('|') ? '|' : ',';
    const cols = line.split(delimiter).map((c) => c.trim());
    if (cols.length < 2) return;

    const firstColClean = cols[0].replace(/^#/, '').trim();
    if (
      idx === 0 &&
      (firstColClean === '' ||
        isNaN(Number(firstColClean)) ||
        /^(no|num|number|#)/i.test(firstColClean))
    ) {
      return;
    }

    const num = firstColClean || String(idx + 1);
    const name = cols[1] || 'Unknown Player';
    const pos = cols[2] || 'G';
    const classYear = cols[3] || '';
    const height = cols[4] || '';
    const hometown = cols[5] || '';
    const pronunciation = cols[6] || '';

    parsed.push({
      id: `${prefix}-${Date.now()}-${idx}`,
      num,
      name,
      pos,
      height,
      classYear,
      hometown,
      pronunciation,
      fouls: 0,
      starter: false
    });
  });

  return parsed;
}

const SAMPLE_HOME_ROSTER_PASTE = `##\tName\tPos\tCl\tHt\tHometown\tPronunciation
2\tCaleb Davis\tG\tSr.\t6-1\tBaltimore, Md.\tKAY-leb DAY-vis
4\tJordan Miller\tG\tJr.\t6-3\tLancaster, Pa.\tJOR-dan MIL-ler
5\tAidan Brooks\tG\tSo.\t6-0\tCherry Hill, N.J.\tAY-den BROOKS
11\tNate Williams\tF\tSr.\t6-6\tAlexandria, Va.\tNAYT WIL-yums
14\tSamir Patel\tG\tFr.\t6-2\tEdison, N.J.\tsuh-MEER puh-TEL
22\tLiam O'Connor\tF\tJr.\t6-7\tWest Chester, Pa.\tLEE-am oh-KON-ner
24\tDevon Ross\tF\tSo.\t6-5\tSilver Spring, Md.\tDEV-on ROSS
31\tTyler Grant\tF\tSr.\t6-8\tMorristown, N.J.\tTY-ler GRANT
34\tMarcus Vance\tC\tSr.\t6-10\tHarrisburg, Pa.\tMAR-kus VANCE
42\tOwen Gallagher\tC\tFr.\t6-9\tWilmington, Del.\tOH-en GAL-uh-her`;

const SAMPLE_VISITOR_ROSTER_PASTE = `##\tName\tPos\tCl\tHt\tHometown\tPronunciation
1\tKieran Thorne\tG\tJr.\t6-0\tPrinceton, N.J.\tKEER-an THORN
3\tMateo Alvarez\tG\tSr.\t6-2\tWhite Plains, N.Y.\tmuh-TAY-oh AL-vuh-rez
10\tRyan Vance\tG\tFr.\t6-1\tTowson, Md.\tRY-an VANCE
12\tJulian Mercer\tF\tJr.\t6-6\tBryn Mawr, Pa.\tJOO-lee-an MER-ser
15\tToby Boone\tG\tSo.\t6-4\tReston, Va.\tTOH-bee BOON
21\tDamian Kowalski\tF\tSr.\t6-7\tScranton, Pa.\tDAY-mee-an koh-WALL-skee
25\tElijah Hall\tF\tFr.\t6-5\tNewark, Del.\tih-LY-juh HALL
33\tBrendan Sterling\tC\tSr.\t6-9\tStamford, Conn.\tBREN-dan STER-ling`;

// Initial Reusable Read & Cue Library (Scoped by Sport)
const INITIAL_READ_LIBRARY = [
  {
    id: 'lib-1',
    sport: 'Basketball',
    category: 'Sportsmanship',
    title: 'Centennial Conference Sportsmanship Read',
    trigger: '-12:00 Pregame',
    broadcastRead: true,
    paScript:
      'Gettysburg College and the Centennial Conference promote good sportsmanship by student-athletes, coaches, and spectators. We request your cooperation by supporting the participants and officials in a positive manner.',
    boardRoutes: [
      { id: 'r1', slate: 'Centennial Sportsmanship Fullscreen', zone: 'Main Board' },
      { id: 'r2', slate: 'Clean Lower-Third Graphic', zone: 'Broadcast Feed' }
    ],
    audio: 'Duck Music Bed -18dB during PA read',
    lighting: 'Full Arena House',
    broadcast: 'SIMULCAST READ: Open Stream Mic + Lower Third',
    promoNotes: '',
    bandCue: ''
  },
  {
    id: 'lib-2',
    sport: 'Basketball',
    category: 'Sponsor Read',
    title: 'Adams County Orthopedics Media TO Sponsor',
    trigger: 'Media TO (Under 16:00)',
    broadcastRead: true,
    paScript:
      'Tonight’s broadcast and gameday presentation is brought to you in part by Adams County Orthopedics—proud medical partner of Gettysburg College Athletics!',
    boardRoutes: [
      { id: 'r1', slate: 'Adams County Ortho Logo Slate (15s)', zone: 'Main Board' },
      { id: 'r2', slate: 'Ortho Ribbon Loop', zone: 'Ribbon / Fascia' }
    ],
    audio: 'Sponsor Bed #1 (Level -16dB)',
    lighting: 'Full Arena House',
    broadcast: '60s Commercial Break — Sponsor Bug',
    promoNotes: 'Stage Flex Cam crew at South baseline during first 15s',
    bandCue: 'HOLD — Audio bed active during sponsor read'
  },
  {
    id: 'lib-3',
    sport: 'Basketball',
    category: 'On-Court Promo',
    title: 'Bookstore $500 Half-Court Shot Challenge',
    trigger: 'Halftime :10:00',
    broadcastRead: false,
    paScript:
      'Welcome to halftime at Bream Gym! Please welcome our contestant to center court for the $500 College Bookstore Half-Court Shot Challenge!',
    boardRoutes: [
      { id: 'r1', slate: 'Center Court Iso Cam + Contest Graphic', zone: 'Main Board' },
      { id: 'r2', slate: 'Bookstore Logo Loop', zone: "Scorer's Table LED" }
    ],
    audio: 'Drumroll Bed -> Airhorn / Swish SFX',
    lighting: 'Arena House + Center Court Spot',
    broadcast: 'Halftime Wide Court Cut-In',
    promoNotes: 'Meet contestant at Sec 104 tunnel at :12:00; verify waiver & game ball',
    bandCue: 'Standby for Fight Song immediately if shot goes in!'
  },
  {
    id: 'lib-4',
    sport: 'Basketball',
    category: 'Starting Lineups',
    title: 'Anthem & Starting Lineups Template',
    trigger: '-03:30 Pregame',
    broadcastRead: true,
    paScript:
      'Fans, please rise and remove your hats for our National Anthem... Now let’s meet tonight’s starting lineups! First for the visitors... And now, YOUR GETTYSBURG BULLETS!',
    boardRoutes: [
      { id: 'r1', slate: 'Anthem Flag -> Starter Headshot Cards', zone: 'Main Board' },
      { id: 'r2', slate: 'Orange/Blue Pulse Loop', zone: 'Ribbon / Fascia' },
      { id: 'r3', slate: 'Starter Lower-Third Cards', zone: 'Broadcast Feed' }
    ],
    audio: 'Anthem Track -> Intro Hyped Beat + Foghorn',
    lighting: 'Scene: Intros Blackout + Orange/Blue Sweeps + Center Spot',
    broadcast: 'Live Floor Cam 1 + Starter Graphics',
    promoNotes: 'Line up cheer/dance tunnel along baseline at -04:00',
    bandCue: 'Band tacet during recorded Anthem & PA intros; hit Fight Song after #5 starter'
  },
  {
    id: 'lib-5',
    sport: 'Football',
    category: 'Game Ops / Band',
    title: '3rd Down Defensive Hype & Band Hit',
    trigger: 'Opponent 3rd Down',
    broadcastRead: false,
    paScript: 'IT’S THIRD DOWN AT MUSSELMAN STADIUM! BULLETS FANS, GET ON YOUR FEET AND MAKE SOME NOISE!',
    boardRoutes: [
      { id: 'r1', slate: '3RD DOWN — MAKE NOISE Animation', zone: 'Main Board' },
      { id: 'r2', slate: 'Red/Orange Strobe Bar', zone: 'Ribbon / Fascia' }
    ],
    audio: 'Mute House PA Bed — Live Pep Band',
    lighting: 'Stadium Floods (Night Games)',
    broadcast: 'Crowd Shot / Line of Scrimmage',
    promoNotes: 'Wave rally towels in Student Section West',
    bandCue: 'PLAY: "3rd Down Fanfare" — HARD CUT when offense sets!'
  }
];

const INITIAL_GAMES = [
  {
    id: 'mbb-fm-2026',
    venue: 'Bream Gymnasium',
    sport: 'Basketball',
    title: "Men's Basketball vs. Franklin & Marshall",
    shortTitle: 'MBB vs. F&M',
    format: 'halves',
    tipTime: '7:00 PM',
    homeTeam: {
      name: 'Gettysburg Bullets',
      shortName: 'GETT',
      primaryColor: '#043371',
      accentColor: '#CC4E00',
      roster: [
        { id: 'h1', num: '2', name: 'Caleb Davis', pos: 'G', height: '6-1', classYear: 'Sr.', hometown: 'Baltimore, Md.', pronunciation: 'KAY-leb DAY-vis', fouls: 1, starter: true },
        { id: 'h2', num: '4', name: 'Jordan Miller', pos: 'G', height: '6-3', classYear: 'Jr.', hometown: 'Lancaster, Pa.', pronunciation: 'JOR-dan MIL-ler', fouls: 2, starter: true },
        { id: 'h3', num: '11', name: 'Nate Williams', pos: 'F', height: '6-6', classYear: 'Sr.', hometown: 'Alexandria, Va.', pronunciation: 'NAYT WIL-yums', fouls: 0, starter: true },
        { id: 'h4', num: '22', name: 'Liam O’Connor', pos: 'F', height: '6-7', classYear: 'Jr.', hometown: 'West Chester, Pa.', pronunciation: 'LEE-am oh-KON-ner', fouls: 3, starter: true },
        { id: 'h5', num: '34', name: 'Marcus Vance', pos: 'C', height: '6-10', classYear: 'Sr.', hometown: 'Harrisburg, Pa.', pronunciation: 'MAR-kus VANCE', fouls: 1, starter: true },
        { id: 'h6', num: '5', name: 'Aidan Brooks', pos: 'G', height: '6-0', classYear: 'So.', hometown: 'Cherry Hill, N.J.', pronunciation: 'AY-den BROOKS', fouls: 0, starter: false },
        { id: 'h7', num: '14', name: 'Samir Patel', pos: 'G', height: '6-2', classYear: 'Fr.', hometown: 'Edison, N.J.', pronunciation: 'suh-MEER puh-TEL', fouls: 1, starter: false },
        { id: 'h8', num: '24', name: 'Devon Ross', pos: 'F', height: '6-5', classYear: 'So.', hometown: 'Silver Spring, Md.', pronunciation: 'DEV-on ROSS', fouls: 0, starter: false },
        { id: 'h9', num: '31', name: 'Tyler Grant', pos: 'F', height: '6-8', classYear: 'Sr.', hometown: 'Morristown, N.J.', pronunciation: 'TY-ler GRANT', fouls: 2, starter: false },
        { id: 'h10', num: '42', name: 'Owen Gallagher', pos: 'C', height: '6-9', classYear: 'Fr.', hometown: 'Wilmington, Del.', pronunciation: 'OH-en GAL-uh-her', fouls: 0, starter: false }
      ]
    },
    awayTeam: {
      name: 'Franklin & Marshall Diplomats',
      shortName: 'F&M',
      primaryColor: '#002F6C',
      accentColor: '#94A3B8',
      roster: [
        { id: 'a1', num: '1', name: 'Kieran Thorne', pos: 'G', height: '6-0', classYear: 'Jr.', hometown: 'Princeton, N.J.', pronunciation: 'KEER-an THORN', fouls: 2, starter: true },
        { id: 'a2', num: '3', name: 'Mateo Alvarez', pos: 'G', height: '6-2', classYear: 'Sr.', hometown: 'White Plains, N.Y.', pronunciation: 'muh-TAY-oh AL-vuh-rez', fouls: 1, starter: true },
        { id: 'a3', num: '12', name: 'Julian Mercer', pos: 'F', height: '6-6', classYear: 'Jr.', hometown: 'Bryn Mawr, Pa.', pronunciation: 'JOO-lee-an MER-ser', fouls: 4, starter: true },
        { id: 'a4', num: '21', name: 'Damian Kowalski', pos: 'F', height: '6-7', classYear: 'Sr.', hometown: 'Scranton, Pa.', pronunciation: 'DAY-mee-an koh-WALL-skee', fouls: 1, starter: true },
        { id: 'a5', num: '33', name: 'Brendan Sterling', pos: 'C', height: '6-9', classYear: 'Sr.', hometown: 'Stamford, Conn.', pronunciation: 'BREN-dan STER-ling', fouls: 2, starter: true },
        { id: 'a6', num: '10', name: 'Ryan Vance', pos: 'G', height: '6-1', classYear: 'Fr.', hometown: 'Towson, Md.', pronunciation: 'RY-an VANCE', fouls: 0, starter: false },
        { id: 'a7', num: '15', name: 'Toby Boone', pos: 'G', height: '6-4', classYear: 'So.', hometown: 'Reston, Va.', pronunciation: 'TOH-bee BOON', fouls: 1, starter: false },
        { id: 'a8', num: '25', name: 'Elijah Hall', pos: 'F', height: '6-5', classYear: 'Fr.', hometown: 'Newark, Del.', pronunciation: 'ih-LY-juh HALL', fouls: 0, starter: false }
      ]
    },
    cues: [
      {
        id: 'c-1',
        phase: 'pregame',
        trigger: '-60:00 | 6:00 PM',
        title: 'Doors Open & Warmup Loop',
        status: 'done',
        broadcastRead: false,
        promoReady: true,
        paScript:
          'Welcome to Bream Gymnasium on the campus of Gettysburg College! Tonight your Bullets take on the Franklin & Marshall Diplomats. Tip-off is set for 7:00 PM.',
        boardRoutes: [
          { id: 'br-1', slate: 'Bullets Hype Graphic + Game Clock -60:00', zone: 'Main Board' },
          { id: 'br-2', slate: 'Welcome to Bream Gym Ticker', zone: 'Ribbon / Fascia' }
        ],
        audio: 'Pregame Warmup Playlist (Level -14dB)',
        lighting: 'Full Arena House + Court Floods',
        broadcast: 'Stream Slate: "Coverage Begins at 6:50 PM"',
        promoNotes: 'Set promo table & T-shirt cannons behind North baseline',
        bandCue: 'Pep Band load-in & tuning complete by -25:00'
      },
      {
        id: 'c-2',
        phase: 'pregame',
        trigger: '-12:00 | 6:48 PM',
        title: 'Pregame Sponsor & Sportsmanship Read',
        status: 'done',
        broadcastRead: true,
        promoReady: true,
        paScript:
          'Gettysburg College and the Centennial Conference promote good sportsmanship by student-athletes, coaches, and spectators. We request your cooperation by supporting the participants and officials in a positive manner.',
        boardRoutes: [
          { id: 'br-21', slate: 'Centennial Sportsmanship Fullscreen', zone: 'Main Board' },
          { id: 'br-22', slate: 'Sportsmanship Lower-Third', zone: 'Broadcast Feed' }
        ],
        audio: 'Duck Music Bed -18dB during PA read',
        lighting: 'Full Arena House',
        broadcast: 'SIMULCAST READ: Open Stream Mic + Lower Third Graphic',
        promoNotes: '',
        bandCue: 'Tacet during PA sportsmanship read'
      },
      {
        id: 'c-3',
        phase: 'pregame',
        trigger: '-03:30 | 6:56 PM',
        title: 'National Anthem & Starting Lineups',
        status: 'live',
        broadcastRead: true,
        promoReady: true,
        paScript:
          'Fans, please rise and remove your hats for the playing of our National Anthem... Now, let’s meet the starting lineups! First for the visiting Franklin & Marshall Diplomats... And now, YOUR GETTYSBURG BULLETS!',
        boardRoutes: [
          { id: 'br-31', slate: 'Anthem Flag -> Starter Headshot Cards', zone: 'Main Board' },
          { id: 'br-32', slate: 'Orange/Blue Strobe Loop', zone: 'Ribbon / Fascia' },
          { id: 'br-33', slate: 'Starter Lower-Third Cards', zone: 'Broadcast Feed' }
        ],
        audio: 'Anthem Track -> Intro Hyped Beat + Foghorn on #34',
        lighting: 'Scene: Intros Blackout + Orange/Blue Sweeps + Center Spot',
        broadcast: 'Live Floor Cam 1 + Starter Lower Thirds',
        promoNotes: 'Hold cheer tunnel at baseline until #34 is announced',
        bandCue: 'PLAY: Gettysburg Fight Song immediately after #34 intro'
      },
      {
        id: 'c-4',
        phase: 'ingame',
        trigger: 'First Dead Ball',
        title: 'Student Section T-Shirt Toss',
        status: 'queued',
        broadcastRead: false,
        promoReady: false,
        paScript:
          'Bullets fans, make some noise! Look toward the baseline as the promo crew launches tonight’s Orange & Blue gameday tees!',
        boardRoutes: [
          { id: 'br-41', slate: 'Live Crowd Cam + "MAKE NOISE" Overlay', zone: 'Main Board' },
          { id: 'br-42', slate: 'T-Shirt Toss Graphic', zone: "Scorer's Table LED" }
        ],
        audio: 'Stinger: High-Energy Percussion Loop',
        lighting: 'Full Arena House',
        broadcast: 'Stay on Wide Court / Replay Package',
        promoNotes: '2 promo staff at South baseline with 18 rolled XL tees — clear court before inbound!',
        bandCue: 'HOLD — House audio track running'
      },
      {
        id: 'c-5',
        phase: 'ingame',
        trigger: 'Media TO (Under 16:00)',
        title: 'First Media Timeout — Flex Cam & Sponsor',
        status: 'queued',
        broadcastRead: true,
        promoReady: false,
        paScript:
          'Tonight’s broadcast and gameday presentation is brought to you in part by Adams County Orthopedics. Bullets fans, check out the main board for the Flex Cam!',
        boardRoutes: [
          { id: 'br-51', slate: 'Sponsor Slate (15s) -> Flex Cam (30s)', zone: 'Main Board' },
          { id: 'br-52', slate: 'Adams County Ortho Ribbon', zone: 'Ribbon / Fascia' },
          { id: 'br-53', slate: 'Clean Feed / Commercial Slate', zone: 'Broadcast Feed' }
        ],
        audio: 'Upbeat Pop Bed + Camera Shutter SFX',
        lighting: 'Full Arena House',
        broadcast: '60s Commercial Break #1 (Cue Stream Graphic)',
        promoNotes: 'Point Flex Cam operator toward Student Section Row 3',
        bandCue: 'HOLD — Commercial break audio bed active'
      },
      {
        id: 'c-6',
        phase: 'ingame',
        trigger: 'Home 30s Timeout',
        title: 'Gettysburg Timeout — Pep Band Hype',
        status: 'queued',
        broadcastRead: false,
        promoReady: true,
        paScript:
          'Timeout Gettysburg! Bullets fans, get on your feet and let’s hear it for your Bullets!',
        boardRoutes: [
          { id: 'br-61', slate: '"GETTYSBURG TIMEOUT" + Defense Prompt', zone: 'Main Board' },
          { id: 'br-62', slate: 'DEFENSE Chant Bar', zone: 'Ribbon / Fascia' }
        ],
        audio: 'Mute House Track — Live Pep Band',
        lighting: 'House Hold (Accent LEDs Pulse Orange)',
        broadcast: '30s Break — Sideline Huddle Tight Shot',
        promoNotes: 'Cheer squad rally signs on baseline (no on-court entry)',
        bandCue: 'PLAY: Pep Band Short Groove — HARD CUT at :15 horn!'
      },
      {
        id: 'c-7',
        phase: 'halftime',
        trigger: 'Halftime :15:00 -> :08:00',
        title: 'Halftime $500 Half-Court Shot Contest',
        status: 'queued',
        broadcastRead: false,
        promoReady: false,
        paScript:
          'Welcome to halftime at Bream Gym! Please welcome our contestant to center court for the $500 Bookstore Half-Court Shot Challenge!',
        boardRoutes: [
          { id: 'br-71', slate: 'Center Court Iso Cam + Contest Graphic', zone: 'Main Board' },
          { id: 'br-72', slate: 'Bookstore Logo Loop', zone: "Scorer's Table LED" }
        ],
        audio: 'Drumroll Bed -> Airhorn / Swish SFX',
        lighting: 'Arena House + Center Court Spot',
        broadcast: 'Halftime Studio Desk / Scorebug Loop',
        promoNotes: 'Escort contestant from Section 104 at :11:00; verify sneakers on court',
        bandCue: 'Standby for Fight Song if shot is made; otherwise play at :06:00'
      },
      {
        id: 'c-8',
        phase: 'postgame',
        trigger: 'Final Buzzer (0:00)',
        title: 'Final Score & Next Home Game Read',
        status: 'queued',
        broadcastRead: true,
        promoReady: true,
        paScript:
          'That’s the final buzzer! Your Gettysburg Bullets defeat Franklin & Marshall! Join us back here at Bream Gym this Saturday at 3:00 PM when the Bullets host Swarthmore.',
        boardRoutes: [
          { id: 'br-81', slate: '"BULLETS WIN" Final Slate + Next Game Promo', zone: 'Main Board' },
          { id: 'br-82', slate: 'Final Box Score Graphic', zone: 'Broadcast Feed' }
        ],
        audio: 'Mute House Track — Live Pep Band',
        lighting: 'Victory Strobe Sweep -> Full House',
        broadcast: 'Postgame Wrap + Final Box Score Graphic',
        promoNotes: 'Hand out postgame schedule magnets at main exit doors',
        bandCue: 'PLAY: Gettysburg Fight Song + Alma Mater after handshake line'
      }
    ]
  },
  {
    id: 'wbb-jhu-2026',
    venue: 'Bream Gymnasium',
    sport: 'Basketball',
    title: "Women's Basketball vs. Johns Hopkins",
    shortTitle: "WBB vs. Hopkins",
    format: 'quarters', // 4x10 Quarters: 5 team fouls/qtr = 2-Shot Bonus
    tipTime: '5:00 PM',
    homeTeam: {
      name: 'Gettysburg Bullets',
      shortName: 'GETT',
      roster: [
        { id: 'wh1', num: '3', name: 'Elena Vance', pos: 'G', fouls: 1, starter: true },
        { id: 'wh2', num: '10', name: 'Maya Lin', pos: 'G', fouls: 0, starter: true },
        { id: 'wh3', num: '15', name: 'Claire Bennett', pos: 'F', fouls: 2, starter: true },
        { id: 'wh4', num: '23', name: 'Sophie Callahan', pos: 'F', fouls: 1, starter: true },
        { id: 'wh5', num: '30', name: 'Hannah Brooks', pos: 'C', fouls: 0, starter: true },
        { id: 'wh6', num: '12', name: 'Tessa Morales', pos: 'G', fouls: 1, starter: false },
        { id: 'wh7', num: '20', name: 'Nora Lindqvist', pos: 'F', fouls: 0, starter: false }
      ]
    },
    awayTeam: {
      name: 'Johns Hopkins Blue Jays',
      shortName: 'JHU',
      roster: [
        { id: 'wa1', num: '4', name: 'S. Park', pos: 'G', fouls: 1, starter: true },
        { id: 'wa2', num: '11', name: 'L. Chen', pos: 'G', fouls: 2, starter: true },
        { id: 'wa3', num: '22', name: 'A. Mercer', pos: 'F', fouls: 0, starter: true },
        { id: 'wa4', num: '24', name: 'R. Okafor', pos: 'F', fouls: 1, starter: true },
        { id: 'wa5', num: '35', name: 'M. Kline', pos: 'C', fouls: 2, starter: true }
      ]
    },
    cues: [
      {
        id: 'wc-1',
        phase: 'pregame',
        trigger: '-03:30 | 4:56 PM',
        title: 'Anthem & Starting Lineups',
        status: 'done',
        broadcastRead: true,
        promoReady: true,
        paScript:
          'Ladies and gentlemen, welcome to Bream Gymnasium! Let’s meet the starting five for the Johns Hopkins Blue Jays... And now, YOUR GETTYSBURG BULLETS!',
        boardRoutes: [
          { id: 'wbr-1', slate: 'Starter Headshot Cards', zone: 'Main Board' },
          { id: 'wbr-2', slate: 'Starter Lower Thirds', zone: 'Broadcast Feed' }
        ],
        audio: 'Intro Bed + Spot FX',
        lighting: 'Scene: Intros Blackout + Spot',
        broadcast: 'Live Floor Cam 1 + Starter Lower Thirds',
        promoNotes: 'Baseline flags ready',
        bandCue: 'PLAY: Fight Song after final starter'
      },
      {
        id: 'wc-2',
        phase: 'ingame',
        trigger: 'Q1 Media TO (Under 5:00)',
        title: 'Quarter 1 Media TO — Youth Clinic Salute',
        status: 'live',
        broadcastRead: true,
        promoReady: true,
        paScript:
          'Bullets fans, direct your attention to center court as we recognize our Gettysburg Youth Basketball Clinic participants!',
        boardRoutes: [
          { id: 'wbr-21', slate: 'Live Center Court Cam + Clinic Banner', zone: 'Main Board' },
          { id: 'wbr-22', slate: 'Youth Clinic Ribbon', zone: 'Ribbon / Fascia' }
        ],
        audio: 'Upbeat Family Bed',
        lighting: 'Full Arena House',
        broadcast: '60s Break — Show Youth Salute on Stream',
        promoNotes: '25 youth campers enter from North baseline; clear court at :15 horn',
        bandCue: 'HOLD — Family audio bed active'
      },
      {
        id: 'wc-3',
        phase: 'ingame',
        trigger: 'End of Q1 / Q3 Break',
        title: 'Quarter Break — Dance Cam',
        status: 'queued',
        broadcastRead: false,
        promoReady: false,
        paScript:
          'At the end of the quarter, get on your feet for the Bream Gym Dance Cam!',
        boardRoutes: [
          { id: 'wbr-31', slate: 'Crowd Dance Cam Overlay', zone: 'Main Board' }
        ],
        audio: 'Dance Mix Stinger',
        lighting: 'Full Arena House',
        broadcast: 'Quarter Break Slate (75s)',
        promoNotes: 'Spotter highlight kids/students on East bleachers',
        bandCue: 'HOLD — Dance Mix Stinger'
      }
    ]
  },
  {
    id: 'fb-muhl-2026',
    venue: 'Musselman Stadium',
    sport: 'Football',
    title: 'Football vs. Muhlenberg (Homecoming)',
    shortTitle: 'FB vs. Muhlenberg',
    format: 'quarters',
    tipTime: '1:00 PM',
    homeTeam: {
      name: 'Gettysburg Bullets',
      shortName: 'GETT',
      roster: [
        { id: 'fb1', num: '7', name: 'R. Callahan', pos: 'QB', fouls: 0, starter: true },
        { id: 'fb2', num: '21', name: 'D. Mercer', pos: 'RB', fouls: 0, starter: true },
        { id: 'fb3', num: '88', name: 'T. Vance', pos: 'WR', fouls: 0, starter: true },
        { id: 'fb4', num: '54', name: 'M. Kovacs', pos: 'LB', fouls: 0, starter: true }
      ]
    },
    awayTeam: {
      name: 'Muhlenberg Mules',
      shortName: 'MUHL',
      roster: [
        { id: 'fba1', num: '12', name: 'J. Carter', pos: 'QB', fouls: 0, starter: true },
        { id: 'fba2', num: '44', name: 'B. Stone', pos: 'DE', fouls: 0, starter: true }
      ]
    },
    cues: [
      {
        id: 'fbc-1',
        phase: 'pregame',
        trigger: '-15:00 | 12:45 PM',
        title: 'Marching Band Pregame Show & Anthem',
        status: 'done',
        broadcastRead: true,
        promoReady: true,
        paScript:
          'Ladies and gentlemen, taking the field at Musselman Stadium, the Gettysburg College Bullets Marching Band!',
        boardRoutes: [
          { id: 'fbr-1', slate: 'Live Band Wide Cam + Homecoming Crest', zone: 'Main Board' },
          { id: 'fbr-2', slate: 'Homecoming Welcome Ribbon', zone: 'Ribbon / Fascia' }
        ],
        audio: 'Field Wireless Mics 1-4 Open (Mute Press Box Music)',
        lighting: 'Daylight / Stadium Floods',
        broadcast: 'Pregame Show Live Feed',
        promoNotes: 'Color Guard enters from South Endzone gate at -16:00',
        bandCue: 'PLAY: Full Pregame Show -> National Anthem -> Tunnel Formation'
      },
      {
        id: 'fbc-2',
        phase: 'ingame',
        trigger: 'Opponent 3rd Down',
        title: '3rd Down Defensive Stop Hype',
        status: 'live',
        broadcastRead: false,
        promoReady: true,
        paScript:
          'IT’S THIRD DOWN AT MUSSELMAN STADIUM! BULLETS FANS, GET ON YOUR FEET AND MAKE SOME NOISE!',
        boardRoutes: [
          { id: 'fbr-21', slate: '3RD DOWN — MAKE NOISE Animation', zone: 'Main Board' },
          { id: 'fbr-22', slate: 'Orange/Blue Strobe Bar', zone: 'Ribbon / Fascia' }
        ],
        audio: 'Mute Press Box Track — Live Band Fanfare',
        lighting: 'Daylight',
        broadcast: 'Line of Scrimmage Tight Shot',
        promoNotes: 'Rally towel wave in West Student Section',
        bandCue: 'PLAY: "3rd Down Fanfare" — HARD CUT as soon as offense sets!'
      },
      {
        id: 'fbc-3',
        phase: 'ingame',
        trigger: 'End of Q1 Break',
        title: 'Quarter Break — Homecoming Court Recognition',
        status: 'queued',
        broadcastRead: true,
        promoReady: false,
        paScript:
          'Between the first and second quarters, please direct your attention to the 50-yard line as we recognize the 2026 Gettysburg Homecoming Court!',
        boardRoutes: [
          { id: 'fbr-31', slate: '50-Yard Line Cam + Court Name Lower Thirds', zone: 'Main Board' },
          { id: 'fbr-32', slate: 'Homecoming Court Graphics', zone: 'Broadcast Feed' }
        ],
        audio: 'Ceremonial Underscore Bed (Level -18dB)',
        lighting: 'Daylight',
        broadcast: 'Stay Live on Field — Do Not Cut to Break',
        promoNotes: 'Stage 8 Homecoming Court pairs at 50-yard sideline with :45 left in Q1',
        bandCue: 'HOLD — Ceremonial audio bed during PA bios; hit fanfare at end'
      }
    ]
  }
];

const ROLES = [
  { id: 'producer', label: 'Producer / Master', short: 'Producer', icon: Monitor, desc: 'Full Multi-Dept Control, Clock & Comms' },
  { id: 'pa', label: 'PA Announcer', short: 'PA', icon: Mic, desc: 'Reads, Lineups, Rosters, Fouls & Timeouts' },
  { id: 'board', label: 'Board / TV', short: 'Board/TV', icon: Tv, desc: 'Slate → Zone Video Board Routing' },
  { id: 'musicstats', label: 'Music / Stats', short: 'Music/Stats', icon: BarChart3, desc: 'Audio Cues, Sounders & Live Sub Alerts' },
  { id: 'promo', label: 'Promo Team', short: 'Promo', icon: Smartphone, desc: 'On-Court Contests & Ready Check-In' },
  { id: 'band', label: 'Band / Pep Band', short: 'Band', icon: Music, desc: 'Play/Hold Cues & Hard Cut-Offs' },
  { id: 'broadcast', label: 'Broadcast / Stream', short: 'Broadcast', icon: Radio, desc: 'Commercial Breaks, Mic Opens & Lower Thirds' }
];

const DEFAULT_BOARD_ZONES = [
  'Main Board',
  'Ribbon / Fascia',
  "Scorer's Table LED",
  'Broadcast Feed',
  'Aux / Concourse'
];

const LIBRARY_CATEGORIES = [
  'Sponsor Read',
  'Pregame',
  'In-Game Promo',
  'Halftime',
  'Postgame',
  'Game Ops / Band',
  'Saved Template'
];

const LIBRARY_SPORTS = [
  'All Sports',
  'Basketball',
  'Football',
  'Soccer',
  'Lacrosse',
  'Volleyball',
  'Baseball / Softball'
];

const DEFAULT_QUICK_PA_NOTES = [
  'Sub #24 in at next whistle',
  'Read sponsor tag after free throws',
  'Shorten media timeout to :30',
  'Pronunciation check: #21 Ko-WALL-skee',
  'Hold lineup intro — TV waiting for cue'
];

const PHASES = [
  { id: 'all', label: 'All Phases' },
  { id: 'pregame', label: 'Pregame' },
  { id: 'ingame', label: 'In-Game Cues' },
  { id: 'halftime', label: 'Halftime' },
  { id: 'postgame', label: 'Postgame' }
];

export default function App() {
  // Firebase Auth & Cloud Sync State
  const [user, setUser] = useState(null);
  const [cloudStatus, setCloudStatus] = useState('connecting'); // 'connecting' | 'synced' | 'error'
  const [cloudError, setCloudError] = useState('');
  const [cloudSchemaMode, setCloudSchemaMode] = useState('v2'); // 'v2' | 'migrating' | 'legacy'
  const hierarchyModeRef = useRef('v2');
  const migrationStartedRef = useRef(false);
  const gamePathByIdRef = useRef({});
  const cueIdsByGameRef = useRef({});

  // Launchpad / Navigation State
  const [showLaunchpad, setShowLaunchpad] = useState(true);
  const [showArchivedGames, setShowArchivedGames] = useState(false);
  const [isNewGameModalOpen, setIsNewGameModalOpen] = useState(false);
  const [newGameForm, setNewGameForm] = useState({
    venue: 'Bream Gymnasium',
    sport: 'Basketball',
    title: '',
    shortTitle: '',
    format: 'halves',
    tipTime: '7:00 PM',
    homeName: 'Gettysburg Bullets',
    homeShort: 'GETT',
    awayName: '',
    awayShort: ''
  });

  // Games & Library State
  const [games, setGames] = useState(() => readLocalCache('games', INITIAL_GAMES));
  const [activeGameId, setActiveGameId] = useState(INITIAL_GAMES[0].id);
  const [readLibrary, setReadLibrary] = useState(() => readLocalCache('library', INITIAL_READ_LIBRARY));
  const [boardZones, setBoardZones] = useState(() => readLocalCache('videoZones', DEFAULT_BOARD_ZONES));
  const [quickNotes, setQuickNotes] = useState(() => readLocalCache('quickNotes', DEFAULT_QUICK_PA_NOTES));
  const [isManagingQuickNotes, setIsManagingQuickNotes] = useState(false);
  const [newQuickNoteInput, setNewQuickNoteInput] = useState('');
  const [editingLibItem, setEditingLibItem] = useState(null);
  const [isNewLibItem, setIsNewLibItem] = useState(false);
  const [isZonesModalOpen, setIsZonesModalOpen] = useState(false);
  const [zonesDraft, setZonesDraft] = useState(DEFAULT_BOARD_ZONES);
  const [newZoneInput, setNewZoneInput] = useState('');

  // Connect-As Role State
  const [activeRole, setActiveRole] = useState('producer'); // 'producer' | 'pa' | 'board' | 'musicstats' | 'promo' | 'band' | 'broadcast'
  const [isSendNoteOpen, setIsSendNoteOpen] = useState(false);
  const [noteTarget, setNoteTarget] = useState('pa'); // 'pa' | 'promo' | 'band' | 'board' | 'all'
  const [noteText, setNoteText] = useState('');
  const [activeAlert, setActiveAlert] = useState(null); // { id, fromRole, target, text, sentAt, acknowledged, ackBy?, ackAt?, replyText? }
  const [alertLog, setAlertLog] = useState([]); // newest-first message history synced via liveState
  const [isAlertLogOpen, setIsAlertLogOpen] = useState(false);

  // Offline Resilience & Printable Packet Modal State
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [printRole, setPrintRole] = useState('producer');
  const [printIncludeRosters, setPrintIncludeRosters] = useState(true);
  const [printIncludeLineups, setPrintIncludeLineups] = useState(true);

  // Persist key state to localStorage for venue dead spots
  useEffect(() => { writeLocalCache('games', games); }, [games]);
  useEffect(() => { writeLocalCache('library', readLibrary); }, [readLibrary]);
  useEffect(() => { writeLocalCache('videoZones', boardZones); }, [boardZones]);
  useEffect(() => { writeLocalCache('quickNotes', quickNotes); }, [quickNotes]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Cue Editor Modal State
  const [editingCue, setEditingCue] = useState(null);
  const [isNewCueModal, setIsNewCueModal] = useState(false);

  // PA Sidecar Roster Tab
  const [rosterTab, setRosterTab] = useState('home');
  const [paViewTab, setPaViewTab] = useState('reads'); // 'reads' | 'rosters'
  const [paSidesFlipped, setPaSidesFlipped] = useState(false); // false = Home Left / Away Right, true = Away Left / Home Right

  // Phase Filter & Reusable Read Library Drawer State
  const [activePhase, setActivePhase] = useState('all');
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [libraryCategory, setLibraryCategory] = useState('All');
  const [librarySearch, setLibrarySearch] = useState('');
  const [insertTargetPhase, setInsertTargetPhase] = useState('ingame');

  // Header Clocks State (Local Clock + Synchronized Countdown Clock)
  const [clockStr, setClockStr] = useState('');
  const [countdownSeconds, setCountdownSeconds] = useState(60);
  const [countdownPresetSeconds, setCountdownPresetSeconds] = useState(60);
  const [countdownPresetLabel, setCountdownPresetLabel] = useState(':60');
  const [countdownRunning, setCountdownRunning] = useState(false);
  const [countdownMode, setCountdownMode] = useState('manual'); // 'manual' | 'pregame'
  const [allowPaClockControl, setAllowPaClockControl] = useState(false);

  // Roster Paste Import Modal State
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importSide, setImportSide] = useState('home'); // 'home' | 'away'
  const [importRawText, setImportRawText] = useState('');

  // Auto-Built Starting Lineup Read State
  const [lineupSortMode, setLineupSortMode] = useState('position'); // 'position' | 'number' | 'click'
  const [lineupCadence, setLineupCadence] = useState('standard'); // 'standard' | 'arena' | 'compact'
  const [coachIntroOrder, setCoachIntroOrder] = useState('hc-first'); // 'hc-first' | 'asst-first' | 'hc-only'
  const [coachIntroStyle, setCoachIntroStyle] = useState('standard'); // 'standard' | 'arena' | 'compact'
  const [coachShowSeason, setCoachShowSeason] = useState(true);
  const [lineupShowClass, setLineupShowClass] = useState(true);
  const [lineupShowHometown, setLineupShowHometown] = useState(true);
  const [lineupShowPronunciation, setLineupShowPronunciation] = useState(true);
  const [lineupShowCoaches, setLineupShowCoaches] = useState(true);
  const [lineupShowOfficials, setLineupShowOfficials] = useState(true);
  const [lineupReadTab, setLineupReadTab] = useState('both'); // 'both' | 'away' | 'home'
  const [lineupSyncBanner, setLineupSyncBanner] = useState(false);

  // One-Tap Live Undo Stacks (scoped per gameId)
  const [cueUndoStack, setCueUndoStack] = useState([]); // [{ gameId, prevStatuses, label }]
  const [foulUndoStack, setFoulUndoStack] = useState([]); // [{ gameId, type, side, playerId?, prevPlayerFouls?, prevTeamFouls, label }]

  // Rolling Tipoff Time & Doubleheader Modal State
  const [isTipModalOpen, setIsTipModalOpen] = useState(false);
  const [tipTimeDraft, setTipTimeDraft] = useState('7:00 PM');
  const [shiftPregameCues, setShiftPregameCues] = useState(true);

  // Coaches & Officials Editor Modal State
  const [isStaffModalOpen, setIsStaffModalOpen] = useState(false);
  const [staffDraft, setStaffDraft] = useState({
    homeHeadCoach: '',
    homeHeadCoachSeason: '',
    homeAssistants: '',
    awayHeadCoach: '',
    awayHeadCoachSeason: '',
    awayAssistants: '',
    referee: '',
    umpire1: '',
    umpire2: ''
  });

  // Team Colors Customization Modal State
  const [isColorsModalOpen, setIsColorsModalOpen] = useState(false);
  const [colorsDraft, setColorsDraft] = useState({
    homePrimary: '#043371',
    homeAccent: '#CC4E00',
    awayPrimary: '#334155',
    awayAccent: '#94A3B8'
  });

  // Configurable Timeout Rules Modal State
  const [isTimeoutRulesOpen, setIsTimeoutRulesOpen] = useState(false);
  const [timeoutRulesDraft, setTimeoutRulesDraft] = useState({
    presetName: "NCAA Men's (Non-Media)",
    fullCount: 4,
    thirtyCount: 2,
    fullLabel: '75',
    thirtyLabel: '30',
    applyReset: true
  });

  // Dead-Ball Substitution Queue & Handoff State
  const [subQueue, setSubQueue] = useState([]);
  const [announcedSubsLog, setAnnouncedSubsLog] = useState([]);
  const [showSubsLog, setShowSubsLog] = useState(false);
  const [subBuilderSide, setSubBuilderSide] = useState('home');
  const [subBuilderInId, setSubBuilderInId] = useState('');
  const [subBuilderOutId, setSubBuilderOutId] = useState('');
  const [subTargetVideo, setSubTargetVideo] = useState(true);
  const [subTargetMusic, setSubTargetMusic] = useState(true);
  const [subTargetStats, setSubTargetStats] = useState(true);

  // Manual PA Foul & Timeout State per game
  const [trackerStateByGame, setTrackerStateByGame] = useState({
    'mbb-fm-2026': {
      period: '1st Half',
      timeoutPresetName: "NCAA Men's (Non-Media)",
      fullLabel: '75',
      thirtyLabel: '30',
      homePeriodFouls: 6,
      awayPeriodFouls: 8,
      homeFullUsed: [true, false, false, false],
      homeThirtyUsed: [false, false],
      awayFullUsed: [true, true, false, false],
      awayThirtyUsed: [true, false]
    },
    'wbb-jhu-2026': {
      period: 'Q1',
      timeoutPresetName: "NCAA Women's (Non-Media)",
      fullLabel: '60',
      thirtyLabel: '30',
      homePeriodFouls: 4,
      awayPeriodFouls: 5,
      homeFullUsed: [false, false],
      homeThirtyUsed: [true, false, false],
      awayFullUsed: [true, false],
      awayThirtyUsed: [false, false, false]
    },
    'fb-muhl-2026': {
      period: 'Q1',
      homePeriodFouls: 0,
      awayPeriodFouls: 0,
      homeFullUsed: [false, false, false],
      homeThirtyUsed: [false, false],
      awayFullUsed: [false, false, false],
      awayThirtyUsed: [false, false]
    }
  });

  // Derived Active Game & Tracker State
  const activeGame = useMemo(
    () => games.find((g) => g.id === activeGameId) || games[0] || INITIAL_GAMES[0],
    [games, activeGameId]
  );

  const tracker = trackerStateByGame[activeGame.id] || {
    period: activeGame.format === 'quarters' ? 'Q1' : '1st Half',
    homePeriodFouls: 0,
    awayPeriodFouls: 0,
    homeFullUsed: [false, false, false],
    homeThirtyUsed: [false, false],
    awayFullUsed: [false, false, false],
    awayThirtyUsed: [false, false]
  };

  // Helpers: Formatting, Bonus Status, Countdown
  const formatCountdown = (totalSeconds) => {
    const safe = Math.max(0, Math.floor(totalSeconds || 0));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const getBonusStatus = (fouls) => {
    if (activeGame.format === 'quarters') {
      if (fouls >= 5) return { level: 'double', label: 'DOUBLE BONUS (2)' };
      if (fouls === 4) return { level: 'warn', label: 'NEXT: BONUS' };
      return null;
    }
    if (fouls >= 10) return { level: 'double', label: 'DOUBLE BONUS (2)' };
    if (fouls >= 7) return { level: 'single', label: 'BONUS (1+1)' };
    if (fouls === 6) return { level: 'warn', label: 'NEXT: 1+1' };
    return null;
  };

  const canControlClock =
    activeRole === 'producer' || (activeRole === 'pa' && allowPaClockControl);

  const parseClockTimeToMinutes = (str) => {
    if (!str) return null;
    const ampmMatch = String(str).match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (ampmMatch) {
      let hrs = parseInt(ampmMatch[1], 10);
      const mins = parseInt(ampmMatch[2], 10);
      const ampm = ampmMatch[3].toUpperCase();
      if (ampm === 'PM' && hrs < 12) hrs += 12;
      if (ampm === 'AM' && hrs === 12) hrs = 0;
      return hrs * 60 + mins;
    }
    const milMatch = String(str).match(/^(\d{1,2}):(\d{2})$/);
    if (milMatch) {
      return parseInt(milMatch[1], 10) * 60 + parseInt(milMatch[2], 10);
    }
    return null;
  };

  const formatMinutesToClockTime = (totalMins) => {
    const wrapped = ((totalMins % 1440) + 1440) % 1440;
    const hrs24 = Math.floor(wrapped / 60);
    const mins = wrapped % 60;
    const ampm = hrs24 >= 12 ? 'PM' : 'AM';
    const hrs12 = hrs24 % 12 === 0 ? 12 : hrs24 % 12;
    return `${hrs12}:${String(mins).padStart(2, '0')} ${ampm}`;
  };

  // Minus-time offset from tipoff (e.g. "-3:00", "-03:30", "-60:00", "0:00", or legacy "-03:30 | 6:56 PM")
  const parseTipOffsetSeconds = (trigger) => {
    if (!trigger) return null;
    const raw = String(trigger).trim();
    const negMatch = raw.match(/^-\s*(\d{1,3}):([0-5]\d)(?:\s*\|.*)?$/);
    if (negMatch) {
      return -(parseInt(negMatch[1], 10) * 60 + parseInt(negMatch[2], 10));
    }
    const zeroMatch = raw.match(/^0{1,2}:00(?:\s*\|.*)?$/);
    if (zeroMatch) return 0;
    return null;
  };

  const formatTipOffsetLabel = (offsetSeconds) => {
    const abs = Math.abs(offsetSeconds);
    const mins = Math.floor(abs / 60);
    const secs = abs % 60;
    const sign = offsetSeconds < 0 ? '-' : '';
    return `${sign}${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const formatSecondsFromMidnight = (totalSeconds) => {
    const normalized = ((Math.floor(totalSeconds) % 86400) + 86400) % 86400;
    const totalMins = Math.floor(normalized / 60);
    return formatMinutesToClockTime(totalMins);
  };

  const resolveCueTriggerDisplay = (cue, tipTime) => {
    const rawTrigger = typeof cue === 'string' ? cue : cue?.trigger || '';
    if (!rawTrigger) return '';
    const offsetSec = parseTipOffsetSeconds(rawTrigger);
    const tipMins = parseClockTimeToMinutes(tipTime);
    if (offsetSec !== null && tipMins !== null) {
      const targetSec = tipMins * 60 + offsetSec;
      return `${formatTipOffsetLabel(offsetSec)} | ${formatSecondsFromMidnight(targetSec)}`;
    }
    return rawTrigger;
  };

  const getCueTargetDate = (cue, tipTime) => {
    const rawTrigger = cue?.trigger || '';
    if (!rawTrigger) return null;
    const offsetSec = parseTipOffsetSeconds(rawTrigger);
    const tipMins = parseClockTimeToMinutes(tipTime);
    if (offsetSec !== null && tipMins !== null) {
      const targetSec = tipMins * 60 + offsetSec;
      const normalized = ((targetSec % 86400) + 86400) % 86400;
      const hrs = Math.floor(normalized / 3600);
      const mins = Math.floor((normalized % 3600) / 60);
      const secs = normalized % 60;
      const target = new Date();
      target.setHours(hrs, mins, secs, 0);
      return target;
    }
    const match = rawTrigger.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!match) return null;
    let hrs = parseInt(match[1], 10);
    const mins = parseInt(match[2], 10);
    const ampm = match[3].toUpperCase();
    if (ampm === 'PM' && hrs < 12) hrs += 12;
    if (ampm === 'AM' && hrs === 12) hrs = 0;
    const target = new Date();
    target.setHours(hrs, mins, 0, 0);
    return target;
  };

  const shiftTriggerByMinutes = (trigger, deltaMins) => {
    if (!trigger) return trigger;
    // Offset-based cues dynamically recalculate from tipTime; normalize to pure offset if needed
    const offsetSec = parseTipOffsetSeconds(trigger);
    if (offsetSec !== null) return formatTipOffsetLabel(offsetSec);
    if (!deltaMins) return trigger;
    return trigger.replace(/(\d{1,2}:\d{2}\s*(?:AM|PM))/gi, (match) => {
      const m = parseClockTimeToMinutes(match);
      if (m === null) return match;
      return formatMinutesToClockTime(m + deltaMins);
    });
  };

  // Cue Duration Helpers: exact video/GFX length (durationSec) or spoken PA word-count estimate
  const parseDurationInput = (val) => {
    if (val === null || val === undefined) return null;
    const raw = String(val).trim().toLowerCase().replace(/s$/, '');
    if (!raw) return null;
    const mmss = raw.match(/^(\d{1,3}):([0-5]\d)$/);
    if (mmss) {
      return parseInt(mmss[1], 10) * 60 + parseInt(mmss[2], 10);
    }
    if (/^\d+$/.test(raw)) {
      const secs = parseInt(raw, 10);
      return secs > 0 ? secs : null;
    }
    return null;
  };

  const formatDurationShort = (secs) => {
    const safe = Math.max(0, Math.round(secs || 0));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const getCueDurationInfo = (cue) => {
    if (!cue) return null;
    if (typeof cue.durationSec === 'number' && cue.durationSec > 0) {
      return {
        seconds: cue.durationSec,
        exact: true,
        label: formatDurationShort(cue.durationSec)
      };
    }
    const script = (cue.paScript || '').trim();
    if (!script) return null;
    const words = script.split(/\s+/).filter(Boolean).length;
    if (words === 0) return null;
    // Arena PA pace: ~140 words/min (~2.33 words/sec), rounded up to nearest 5s
    const rawSec = words / (140 / 60);
    const estSec = Math.max(5, Math.ceil(rawSec / 5) * 5);
    return {
      seconds: estSec,
      exact: false,
      label: `~${formatDurationShort(estSec)} est.`
    };
  };

  const chainNextCueOffset = (cueId) => {
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const idx = g.cues.findIndex((c) => c.id === cueId);
        if (idx < 0) return g;
        const curr = g.cues[idx];
        const currOffset = parseTipOffsetSeconds(curr.trigger);
        const dur = getCueDurationInfo(curr);
        if (currOffset === null || !dur) return g;
        // Find next cue in the same phase
        let nextIdx = idx + 1;
        while (nextIdx < g.cues.length && g.cues[nextIdx].phase !== curr.phase) {
          nextIdx += 1;
        }
        if (nextIdx >= g.cues.length) return g;
        const nextOffset = Math.min(0, currOffset + dur.seconds);
        const updatedCues = g.cues.map((c, i) =>
          i === nextIdx ? { ...c, trigger: formatTipOffsetLabel(nextOffset) } : c
        );
        const updatedGame = { ...g, cues: updatedCues };
        syncGameDoc(updatedGame);
        return updatedGame;
      })
    );
  };

  const getOffsetTipTimeFromNow = (offsetMins) => {
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    return formatMinutesToClockTime(nowMins + offsetMins);
  };

  const openTipTimeModal = () => {
    setTipTimeDraft(activeGame.tipTime || '7:00 PM');
    setShiftPregameCues(true);
    setIsTipModalOpen(true);
  };

  const tipDeltaMinutes = useMemo(() => {
    const oldM = parseClockTimeToMinutes(activeGame.tipTime);
    const newM = parseClockTimeToMinutes(tipTimeDraft);
    if (oldM === null || newM === null) return 0;
    return newM - oldM;
  }, [activeGame.tipTime, tipTimeDraft]);

  const sameVenueOtherGames = useMemo(
    () => games.filter((g) => !g.archived && g.venue === activeGame.venue && g.id !== activeGame.id),
    [games, activeGame.venue, activeGame.id]
  );

  const saveRollingTipTime = () => {
    const parsedNew = parseClockTimeToMinutes(tipTimeDraft);
    const formattedTip = parsedNew !== null ? formatMinutesToClockTime(parsedNew) : tipTimeDraft.trim() || activeGame.tipTime;
    const delta = tipDeltaMinutes;

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updatedCues =
          shiftPregameCues && delta !== 0
            ? g.cues.map((c) =>
                c.phase === 'pregame'
                  ? { ...c, trigger: shiftTriggerByMinutes(c.trigger, delta) }
                  : c
              )
            : g.cues;
        const updated = {
          ...g,
          tipTime: formattedTip,
          cues: updatedCues
        };
        syncGameDoc(updated);
        return updated;
      })
    );
    setIsTipModalOpen(false);
  };

  const switchToGame2 = (targetGameId, customTipTime = null) => {
    const targetGame = games.find((g) => g.id === targetGameId);
    if (!targetGame) return;

    // Optional rolling tipoff shift on Game 2 (e.g., 25 min post-Game 1)
    if (customTipTime) {
      const oldM = parseClockTimeToMinutes(targetGame.tipTime);
      const newM = parseClockTimeToMinutes(customTipTime);
      const delta = oldM !== null && newM !== null ? newM - oldM : 0;
      const formattedTip = newM !== null ? formatMinutesToClockTime(newM) : customTipTime;
      setGames((prev) =>
        prev.map((g) => {
          if (g.id !== targetGameId) return g;
          const updated = {
            ...g,
            tipTime: formattedTip,
            cues:
              delta !== 0
                ? g.cues.map((c) =>
                    c.phase === 'pregame'
                      ? { ...c, trigger: shiftTriggerByMinutes(c.trigger, delta) }
                      : c
                  )
                : g.cues
          };
          syncGameDoc(updated);
          return updated;
        })
      );
    }

    // Build clean reset tracker matching target game format & NCAA non-media defaults
    const isQuarters = targetGame.format === 'quarters';
    const freshTracker = {
      period: isQuarters ? 'Q1' : '1st Half',
      timeoutPresetName: isQuarters ? "NCAA Women's (Non-Media)" : "NCAA Men's (Non-Media)",
      fullLabel: isQuarters ? '60' : '75',
      thirtyLabel: '30',
      homePeriodFouls: 0,
      awayPeriodFouls: 0,
      homeFullUsed: Array(isQuarters ? 2 : 4).fill(false),
      homeThirtyUsed: Array(isQuarters ? 3 : 2).fill(false),
      awayFullUsed: Array(isQuarters ? 2 : 4).fill(false),
      awayThirtyUsed: Array(isQuarters ? 3 : 2).fill(false)
    };

    setActiveGameId(targetGameId);
    setTrackerStateByGame((prev) => ({ ...prev, [targetGameId]: freshTracker }));
    setSubQueue([]);
    setAlertLog([]);
    setActiveAlert(null);
    setCueUndoStack([]);
    setFoulUndoStack([]);
    setCountdownRunning(false);
    setCountdownMode('pregame');
    setIsTipModalOpen(false);
    setShowLaunchpad(false);
    pushLiveState({
      countdownRunning: false,
      countdownMode: 'pregame',
      subQueue: [],
      alertLog: [],
      activeAlert: null,
      tracker: freshTracker
    });
  };

  const pregameCountdownSeconds = useMemo(() => {
    const nextPregame = activeGame.cues.find(
      (c) => c.phase === 'pregame' && c.status !== 'done'
    );
    if (!nextPregame?.trigger) return 0;
    const target = getCueTargetDate(nextPregame, activeGame.tipTime);
    if (!target) return 0;
    const diff = Math.floor((target.getTime() - Date.now()) / 1000);
    return diff > 0 ? diff : 0;
  }, [activeGame.cues, activeGame.tipTime, clockStr]);

  const displayedCountdownSeconds =
    countdownMode === 'pregame' ? pregameCountdownSeconds : countdownSeconds;
  const displayedCountdownLabel =
    countdownMode === 'pregame' ? 'AUTO: NEXT PREGAME' : `COUNTDOWN (${countdownPresetLabel})`;

  // Roster Starter & Foul Helpers
  const togglePlayerStarter = (side, playerId) => {
    const teamKey = side === 'home' ? 'homeTeam' : 'awayTeam';
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const roster = g[teamKey].roster;
        const target = roster.find((p) => p.id === playerId);
        if (!target) return g;
        const currentStarters = roster.filter((p) => p.starter);
        if (!target.starter && currentStarters.length >= 5) return g;

        let nextRoster;
        if (!target.starter) {
          const maxOrder = currentStarters.reduce(
            (max, p, idx) => Math.max(max, p.starterOrder || idx + 1),
            0
          );
          nextRoster = roster.map((p) =>
            p.id === playerId ? { ...p, starter: true, starterOrder: maxOrder + 1 } : p
          );
        } else {
          const remainingSorted = currentStarters
            .filter((p) => p.id !== playerId)
            .sort((a, b) => (a.starterOrder || 99) - (b.starterOrder || 99));
          const orderMap = Object.fromEntries(remainingSorted.map((p, idx) => [p.id, idx + 1]));
          nextRoster = roster.map((p) =>
            p.id === playerId
              ? { ...p, starter: false, starterOrder: null }
              : p.starter
              ? { ...p, starterOrder: orderMap[p.id] || null }
              : p
          );
        }

        const updated = {
          ...g,
          [teamKey]: {
            ...g[teamKey],
            roster: nextRoster
          }
        };
        syncGameDoc(updated);
        return updated;
      })
    );
  };

  const clearTeamStarters = (side) => {
    const teamKey = side === 'home' ? 'homeTeam' : 'awayTeam';
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          [teamKey]: {
            ...g[teamKey],
            roster: g[teamKey].roster.map((p) => ({ ...p, starter: false, starterOrder: null }))
          }
        };
        syncGameDoc(updated);
        return updated;
      })
    );
  };

  const adjustPlayerFoul = (side, playerId, delta) => {
    const teamKey = side === 'home' ? 'homeTeam' : 'awayTeam';
    const foulKey = side === 'home' ? 'homePeriodFouls' : 'awayPeriodFouls';
    const targetPlayer = activeGame[teamKey]?.roster?.find((p) => p.id === playerId);
    if (!targetPlayer) return;

    const prevPlayerFouls = targetPlayer.fouls || 0;
    const nextPlayerFouls = Math.max(0, Math.min(5, prevPlayerFouls + delta));
    if (nextPlayerFouls === prevPlayerFouls) return;

    const prevTeamFouls = tracker[foulKey] || 0;
    setFoulUndoStack((prev) => [
      ...prev.slice(-19),
      {
        gameId: activeGame.id,
        type: 'player',
        side,
        playerId,
        prevPlayerFouls,
        prevTeamFouls,
        label: `#${targetPlayer.num} ${delta > 0 ? '+F' : '-F'}`
      }
    ]);

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          [teamKey]: {
            ...g[teamKey],
            roster: g[teamKey].roster.map((p) =>
              p.id === playerId ? { ...p, fouls: nextPlayerFouls } : p
            )
          }
        };
        syncGameDoc(updated);
        return updated;
      })
    );
    updateTracker((t) => ({
      ...t,
      [foulKey]: Math.max(0, (t[foulKey] || 0) + delta)
    }));
  };

  const latestFoulUndo = [...foulUndoStack].reverse().find((item) => item.gameId === activeGame.id) || null;

  const undoLastFoul = () => {
    if (!latestFoulUndo) return;
    const entryIdx = foulUndoStack.lastIndexOf(latestFoulUndo);
    setFoulUndoStack((prev) => prev.filter((_, idx) => idx !== entryIdx));

    const foulKey = latestFoulUndo.side === 'home' ? 'homePeriodFouls' : 'awayPeriodFouls';
    if (latestFoulUndo.type === 'player' && latestFoulUndo.playerId) {
      const teamKey = latestFoulUndo.side === 'home' ? 'homeTeam' : 'awayTeam';
      setGames((prev) =>
        prev.map((g) => {
          if (g.id !== latestFoulUndo.gameId) return g;
          const updated = {
            ...g,
            [teamKey]: {
              ...g[teamKey],
              roster: g[teamKey].roster.map((p) =>
                p.id === latestFoulUndo.playerId
                  ? { ...p, fouls: latestFoulUndo.prevPlayerFouls }
                  : p
              )
            }
          };
          syncGameDoc(updated);
          return updated;
        })
      );
    }
    updateTracker((t) => ({
      ...t,
      [foulKey]: latestFoulUndo.prevTeamFouls
    }));
  };

  // Parsed Roster Preview & Apply Handler
  const parsedImportPreview = useMemo(
    () => parseRosterText(importRawText, importSide),
    [importRawText, importSide]
  );

  const applyImportedRoster = () => {
    if (parsedImportPreview.length === 0) return;
    const teamKey = importSide === 'home' ? 'homeTeam' : 'awayTeam';
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          [teamKey]: {
            ...g[teamKey],
            roster: parsedImportPreview
          }
        };
        syncGameDoc(updated);
        return updated;
      })
    );
    setImportRawText('');
    setIsImportModalOpen(false);
  };

  // Auto-Built Starting Lineups Read Data
  const generatedLineupData = useMemo(() => {
    const posRank = (pos) => {
      const p = (pos || '').toUpperCase();
      if (p.includes('G')) return 1;
      if (p.includes('F')) return 2;
      if (p.includes('C')) return 3;
      return 4;
    };
    const sortStarters = (list) => {
      const starters = list.filter((p) => p.starter);
      return [...starters].sort((a, b) => {
        if (lineupSortMode === 'click') {
          const oa = a.starterOrder || 999;
          const ob = b.starterOrder || 999;
          if (oa !== ob) return oa - ob;
          return (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0);
        }
        if (lineupSortMode === 'number') {
          return (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0);
        }
        const diff = posRank(a.pos) - posRank(b.pos);
        if (diff !== 0) return diff;
        return (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0);
      });
    };
    const formatLine = (p) => {
      const ht = p.height ? expandHeight(p.height) : '';
      const cl = lineupShowClass && p.classYear ? expandClassYear(p.classYear) : '';
      const pos = p.pos ? expandPosition(p.pos) : '';
      const town = lineupShowHometown && p.hometown ? expandHometown(p.hometown) : '';
      const pron = lineupShowPronunciation && p.pronunciation ? ` [${p.pronunciation}]` : '';

      if (lineupCadence === 'compact') {
        const bio = [ht, cl, pos].filter(Boolean).join(' ');
        const tail = [bio, town].filter(Boolean).join(', ');
        return `#${p.num}, ${p.name}${pron}${tail ? ` — ${tail}` : ''}!`;
      }
      if (lineupCadence === 'arena') {
        const descriptor = [ht, cl].filter(Boolean).join(' ');
        const lead = pos ? `At ${pos}${descriptor ? `, a ${descriptor}` : ''}` : descriptor ? `A ${descriptor}` : 'Starting';
        return `${lead}${town ? ` from ${town}` : ''}... number ${p.num}, ${p.name}${pron}!`;
      }
      const parts = [ht, cl, pos, town ? `from ${town}` : ''].filter(Boolean).join(' ');
      return `A ${parts}... #${p.num}, ${p.name}${pron}!`;
    };
    const awayEntries = sortStarters(activeGame.awayTeam.roster).map((player, index) => ({
      player,
      index,
      line: formatLine(player)
    }));
    const homeEntries = sortStarters(activeGame.homeTeam.roster).map((player, index) => ({
      player,
      index,
      line: formatLine(player)
    }));
    const awayLines = awayEntries.map((e) => e.line);
    const homeLines = homeEntries.map((e) => e.line);

    const normalizeSeasonLabel = (raw) => {
      const s = (raw || '').trim();
      if (!s) return '';
      if (/season|year/i.test(s)) return s;
      if (/^\d+$/.test(s)) {
        const n = parseInt(s, 10);
        const mod100 = n % 100;
        const suffix =
          mod100 >= 11 && mod100 <= 13
            ? 'th'
            : n % 10 === 1
            ? 'st'
            : n % 10 === 2
            ? 'nd'
            : n % 10 === 3
            ? 'rd'
            : 'th';
        return `${n}${suffix} season`;
      }
      if (/^\d+(st|nd|rd|th)$/i.test(s)) return `${s} season`;
      return s;
    };

    const formatCoachLine = (team) => {
      if (!lineupShowCoaches || !team?.headCoach) return '';
      const hc = team.headCoach.trim();
      const teamName = team.name || 'team';
      const asst =
        coachIntroOrder !== 'hc-only' && team.assistants ? team.assistants.trim() : '';
      const season = coachShowSeason ? normalizeSeasonLabel(team.headCoachSeason) : '';

      if (coachIntroStyle === 'compact') {
        const hcPart = season ? `Head Coach: ${hc} (${season}).` : `Head Coach: ${hc}.`;
        if (!asst) return hcPart;
        return coachIntroOrder === 'asst-first'
          ? `Assistants: ${asst}. ${hcPart}`
          : `${hcPart} Assistants: ${asst}.`;
      }

      if (coachIntroStyle === 'arena') {
        const seasonLead = season ? `, in their ${season},` : '';
        const hcLead = `And the ${teamName} Head Coach${seasonLead}... ${hc}!`;
        if (!asst) return hcLead;
        return coachIntroOrder === 'asst-first'
          ? `Assisted by ${asst}. ${hcLead}`
          : `${hcLead} Assisted by ${asst}.`;
      }

      // standard
      const seasonClause = season ? ` in their ${season}` : '';
      if (!asst) {
        return `The ${teamName} are led by Head Coach ${hc}${seasonClause}.`;
      }
      return coachIntroOrder === 'asst-first'
        ? `Assisted by ${asst}, the ${teamName} are led by Head Coach ${hc}${seasonClause}.`
        : `The ${teamName} are led by Head Coach ${hc}${seasonClause}, assisted by ${asst}.`;
    };

    const awayCoachLine = formatCoachLine(activeGame.awayTeam);
    const homeCoachLine = formatCoachLine(activeGame.homeTeam);

    const off = activeGame.officials || {};
    const officialParts = [
      off.referee ? `Referee ${off.referee}` : '',
      off.umpire1 ? `Umpire ${off.umpire1}` : '',
      off.umpire2 ? `Umpire ${off.umpire2}` : ''
    ].filter(Boolean);
    let officialsJoined = '';
    if (officialParts.length === 1) {
      officialsJoined = officialParts[0];
    } else if (officialParts.length === 2) {
      officialsJoined = `${officialParts[0]} and ${officialParts[1]}`;
    } else if (officialParts.length >= 3) {
      officialsJoined = `${officialParts.slice(0, -1).join(', ')}, and ${officialParts[officialParts.length - 1]}`;
    }
    const officialsLine =
      lineupShowOfficials && officialsJoined
        ? `Tonight's officials are ${officialsJoined}.`
        : '';

    const fullScript = [
      `First, for the visiting ${activeGame.awayTeam.name}:`,
      ...awayLines,
      ...(awayCoachLine ? [awayCoachLine] : []),
      `And now, the starting lineup for YOUR ${activeGame.homeTeam.name}:`,
      ...homeLines,
      ...(homeCoachLine ? [homeCoachLine] : []),
      ...(officialsLine ? [officialsLine] : [])
    ].join('\n\n');
    return { awayEntries, homeEntries, awayLines, homeLines, awayCoachLine, homeCoachLine, officialsLine, fullScript };
  }, [
    activeGame.awayTeam,
    activeGame.homeTeam,
    activeGame.officials,
    lineupSortMode,
    lineupCadence,
    lineupShowClass,
    lineupShowHometown,
    lineupShowPronunciation,
    lineupShowCoaches,
    lineupShowOfficials,
    coachIntroOrder,
    coachIntroStyle,
    coachShowSeason
  ]);

  const openStaffModal = () => {
    setStaffDraft({
      homeHeadCoach: activeGame.homeTeam.headCoach || '',
      homeHeadCoachSeason: activeGame.homeTeam.headCoachSeason || '',
      homeAssistants: activeGame.homeTeam.assistants || '',
      awayHeadCoach: activeGame.awayTeam.headCoach || '',
      awayHeadCoachSeason: activeGame.awayTeam.headCoachSeason || '',
      awayAssistants: activeGame.awayTeam.assistants || '',
      referee: activeGame.officials?.referee || '',
      umpire1: activeGame.officials?.umpire1 || '',
      umpire2: activeGame.officials?.umpire2 || ''
    });
    setIsStaffModalOpen(true);
  };

  const saveStaffModal = () => {
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          homeTeam: {
            ...g.homeTeam,
            headCoach: staffDraft.homeHeadCoach.trim(),
            headCoachSeason: staffDraft.homeHeadCoachSeason.trim(),
            assistants: staffDraft.homeAssistants.trim()
          },
          awayTeam: {
            ...g.awayTeam,
            headCoach: staffDraft.awayHeadCoach.trim(),
            headCoachSeason: staffDraft.awayHeadCoachSeason.trim(),
            assistants: staffDraft.awayAssistants.trim()
          },
          officials: {
            referee: staffDraft.referee.trim(),
            umpire1: staffDraft.umpire1.trim(),
            umpire2: staffDraft.umpire2.trim()
          }
        };
        syncGameDoc(updated);
        return updated;
      })
    );
    setIsStaffModalOpen(false);
  };

  const TEAM_COLOR_SWATCHES = [
    { label: 'Gettysburg Blue', hex: '#043371' },
    { label: 'Gettysburg Orange', hex: '#CC4E00' },
    { label: 'Navy', hex: '#0F172A' },
    { label: 'Royal Blue', hex: '#1D4ED8' },
    { label: 'Slate', hex: '#334155' },
    { label: 'Crimson', hex: '#991B1B' },
    { label: 'Scarlet', hex: '#DC2626' },
    { label: 'Maroon', hex: '#6D1D3B' },
    { label: 'Forest Green', hex: '#14532D' },
    { label: 'Emerald', hex: '#059669' },
    { label: 'Purple', hex: '#581C87' },
    { label: 'Gold', hex: '#CA8A04' },
    { label: 'Teal', hex: '#0F766E' },
    { label: 'Charcoal', hex: '#1E293B' }
  ];

  const getTeamColors = (side) => {
    const team = side === 'home' ? activeGame.homeTeam : activeGame.awayTeam;
    if (side === 'home') {
      return {
        primary: team?.primaryColor || '#043371',
        accent: team?.accentColor || '#CC4E00'
      };
    }
    return {
      primary: team?.primaryColor || '#334155',
      accent: team?.accentColor || '#94A3B8'
    };
  };

  const openColorsModal = () => {
    const home = getTeamColors('home');
    const away = getTeamColors('away');
    setColorsDraft({
      homePrimary: home.primary,
      homeAccent: home.accent,
      awayPrimary: away.primary,
      awayAccent: away.accent
    });
    setIsColorsModalOpen(true);
  };

  const saveTeamColors = () => {
    const cleanHex = (val, fallback) => {
      const trimmed = (val || '').trim();
      return /^#[0-9A-Fa-f]{6}$/.test(trimmed) ? trimmed : fallback;
    };
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          homeTeam: {
            ...g.homeTeam,
            primaryColor: cleanHex(colorsDraft.homePrimary, '#043371'),
            accentColor: cleanHex(colorsDraft.homeAccent, '#CC4E00')
          },
          awayTeam: {
            ...g.awayTeam,
            primaryColor: cleanHex(colorsDraft.awayPrimary, '#334155'),
            accentColor: cleanHex(colorsDraft.awayAccent, '#94A3B8')
          }
        };
        syncGameDoc(updated);
        return updated;
      })
    );
    setIsColorsModalOpen(false);
  };

  const TIMEOUT_PRESETS = [
    {
      name: "NCAA Men's (Non-Media)",
      fullCount: 4,
      thirtyCount: 2,
      fullLabel: '75',
      thirtyLabel: '30',
      note: '4 Full (75s) + 2×30s per game. Max 3 timeouts carry over into the 2nd Half; +1 Full per OT.'
    },
    {
      name: "NCAA Men's (Media TOs)",
      fullCount: 1,
      thirtyCount: 3,
      fullLabel: '60',
      thirtyLabel: '30',
      note: '1 Full (60s) + 3×30s per game alongside electronic media timeouts. Max 2×30s carry over to 2H; +1 Full per OT.'
    },
    {
      name: "NCAA Women's (Non-Media)",
      fullCount: 2,
      thirtyCount: 3,
      fullLabel: '60',
      thirtyLabel: '30',
      note: '2 Full (60s) + 3×30s per game. All unused timeouts carry over between quarters and halves; +1 Full per OT.'
    },
    {
      name: "NCAA Women's (Media TOs)",
      fullCount: 1,
      thirtyCount: 3,
      fullLabel: '60',
      thirtyLabel: '30',
      note: '1 Full (60s) + 3×30s per game with 4-quarter media timeout format. +1 Full per OT.'
    },
    {
      name: 'High School (NFHS)',
      fullCount: 3,
      thirtyCount: 2,
      fullLabel: 'F',
      thirtyLabel: '30',
      note: '3 Full (60s) + 2×30s per game. +1 Full timeout awarded for each overtime period.'
    }
  ];

  const resetAllTimeoutPips = () => {
    updateTracker((t) => ({
      ...t,
      homeFullUsed: Array(t.homeFullUsed?.length ?? 4).fill(false),
      awayFullUsed: Array(t.awayFullUsed?.length ?? 4).fill(false),
      homeThirtyUsed: Array(t.homeThirtyUsed?.length ?? 2).fill(false),
      awayThirtyUsed: Array(t.awayThirtyUsed?.length ?? 2).fill(false)
    }));
  };

  const openTimeoutRulesModal = () => {
    setTimeoutRulesDraft({
      presetName: tracker.timeoutPresetName || "Custom",
      fullCount: tracker.homeFullUsed?.length ?? 3,
      thirtyCount: tracker.homeThirtyUsed?.length ?? 2,
      fullLabel: tracker.fullLabel || 'F',
      thirtyLabel: tracker.thirtyLabel || '30',
      applyReset: true
    });
    setIsTimeoutRulesOpen(true);
  };

  const applyTimeoutRules = () => {
    const fCount = Math.max(0, Math.min(8, Number(timeoutRulesDraft.fullCount) || 0));
    const tCount = Math.max(0, Math.min(8, Number(timeoutRulesDraft.thirtyCount) || 0));
    const resizeArr = (arr = [], len) =>
      timeoutRulesDraft.applyReset
        ? Array(len).fill(false)
        : Array.from({ length: len }, (_, i) => Boolean(arr[i]));

    updateTracker((t) => ({
      ...t,
      timeoutPresetName: timeoutRulesDraft.presetName,
      fullLabel: timeoutRulesDraft.fullLabel || 'F',
      thirtyLabel: timeoutRulesDraft.thirtyLabel || '30',
      homeFullUsed: resizeArr(t.homeFullUsed, fCount),
      awayFullUsed: resizeArr(t.awayFullUsed, fCount),
      homeThirtyUsed: resizeArr(t.homeThirtyUsed, tCount),
      awayThirtyUsed: resizeArr(t.awayThirtyUsed, tCount)
    }));
    setIsTimeoutRulesOpen(false);
  };

  // 1. Firebase Authentication (RULE 3: Auth before any Firestore listener)
  useEffect(() => {
    const initAuth = async () => {
      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
          await signInWithCustomToken(auth, __initial_auth_token);
        } else {
          await signInAnonymously(auth);
        }
      } catch (err) {
        console.error('Firebase auth error:', err);
        setCloudError(err?.code || err?.message || 'Auth failed');
        setCloudStatus('error');
      }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
    });
    return () => unsubscribe();
  }, []);

  // 2A. Real-Time Firestore Hierarchy Listener: venues -> sports -> games (no shows_index race conditions)
  useEffect(() => {
    if (!user) return;
    let unsubLegacyFallback = null;
    const pathPrefix = `artifacts/${appId}/public/data/venues/`;

    const applyLoadedGames = (incoming) => {
      setGames((prev) => {
        const prevById = new Map(prev.map((g) => [g.id, g]));
        return incoming.map((meta) => {
          const existing = prevById.get(meta.id);
          // Preserve live subcollection cues already loaded for this game
          const cues = Array.isArray(meta.cues)
            ? meta.cues
            : Array.isArray(existing?.cues)
            ? existing.cues
            : [];
          return { ...existing, ...meta, cues, id: meta.id };
        });
      });
    };

    const migrateOrSeedHierarchy = async () => {
      if (migrationStartedRef.current) return;
      migrationStartedRef.current = true;
      setCloudSchemaMode('migrating');
      try {
        const legacyGamesSnap = await getDocs(
          collection(db, 'artifacts', appId, 'public', 'data', 'games')
        );
        if (!legacyGamesSnap.empty) {
          for (const d of legacyGamesSnap.docs) {
            const legacyGame = { ...d.data(), id: d.id };
            const refs = await writeGameToHierarchy(legacyGame, { includeCues: true });
            if (refs) {
              gamePathByIdRef.current[d.id] = {
                venueId: refs.venueId,
                sportId: refs.sportId,
                venue: refs.venueName,
                sport: refs.sportName
              };
            }
            // Non-destructively copy legacy liveState doc if present
            try {
              const legacyLiveSnap = await getDoc(
                doc(db, 'artifacts', appId, 'public', 'data', 'liveState', d.id)
              );
              if (legacyLiveSnap.exists() && refs?.liveStateRef) {
                await setDoc(refs.liveStateRef, legacyLiveSnap.data(), { merge: true });
              }
            } catch (liveErr) {
              console.warn('Legacy liveState copy skipped for', d.id, liveErr);
            }
          }
        } else {
          for (const g of INITIAL_GAMES) {
            const refs = await writeGameToHierarchy(g, { includeCues: true });
            if (refs) {
              gamePathByIdRef.current[g.id] = {
                venueId: refs.venueId,
                sportId: refs.sportId,
                venue: refs.venueName,
                sport: refs.sportName
              };
            }
          }
        }
        hierarchyModeRef.current = 'v2';
        setCloudSchemaMode('v2');
        setCloudError('');
        setCloudStatus('synced');
      } catch (err) {
        console.error('Hierarchy migration/seed error:', err);
        setCloudError(err?.code || err?.message || 'Migration error');
        setCloudStatus('error');
      }
    };

    const gamesGroupQuery = collectionGroup(db, 'games');
    const unsubGamesGroup = onSnapshot(
      gamesGroupQuery,
      (snapshot) => {
        const scopedDocs = snapshot.docs.filter((d) => d.ref.path.startsWith(pathPrefix));
        if (scopedDocs.length === 0) {
          migrateOrSeedHierarchy();
          return;
        }
        hierarchyModeRef.current = 'v2';
        setCloudSchemaMode('v2');
        const loaded = scopedDocs.map((d) => {
          const data = d.data();
          const parts = d.ref.path.split('/');
          // artifacts/{appId}/public/data/venues/{venueId}/sports/{sportId}/games/{gameId}
          const venueId = parts[5] || data.venueId || slugifyPathSegment(data.venue, 'default-venue');
          const sportId = parts[7] || data.sportId || slugifyPathSegment(data.sport, 'basketball');
          gamePathByIdRef.current[d.id] = {
            venueId,
            sportId,
            venue: data.venue || 'Default Venue',
            sport: data.sport || 'Basketball'
          };
          return { ...data, id: d.id, venueId, sportId };
        });
        applyLoadedGames(loaded);
        setCloudError('');
        setCloudStatus('synced');
      },
      (err) => {
        console.warn('collectionGroup(games) unavailable, falling back to legacy flat collection:', err);
        hierarchyModeRef.current = 'legacy';
        setCloudSchemaMode('legacy');
        const legacyCol = collection(db, 'artifacts', appId, 'public', 'data', 'games');
        unsubLegacyFallback = onSnapshot(
          legacyCol,
          (snap) => {
            if (snap.empty) {
              INITIAL_GAMES.forEach((g) => {
                setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'games', g.id), g, { merge: true }).catch(console.error);
              });
            } else {
              setGames(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
            }
            setCloudError(`Using flat fallback (${err?.code || 'rules'})`);
            setCloudStatus('synced');
          },
          (fallbackErr) => {
            console.error('Firestore fallback games listener error:', fallbackErr);
            setCloudError(fallbackErr?.code || fallbackErr?.message || 'Firestore error');
            setCloudStatus('error');
          }
        );
      }
    );

    const libraryRef = doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'library');
    const unsubLibrary = onSnapshot(
      libraryRef,
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data().items)) {
          setReadLibrary(snap.data().items);
        }
      },
      (err) => console.error('Firestore library listener error:', err)
    );

    const zonesRef = doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'videoZones');
    const unsubZones = onSnapshot(
      zonesRef,
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data().zones) && snap.data().zones.length > 0) {
          setBoardZones(snap.data().zones);
        }
      },
      (err) => console.error('Firestore videoZones listener error:', err)
    );

    const quickNotesRef = doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'quickNotes');
    const unsubQuickNotes = onSnapshot(
      quickNotesRef,
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data().notes)) {
          setQuickNotes(snap.data().notes);
        }
      },
      (err) => console.error('Firestore quickNotes listener error:', err)
    );

    return () => {
      unsubGamesGroup();
      if (unsubLegacyFallback) unsubLegacyFallback();
      unsubLibrary();
      unsubZones();
      unsubQuickNotes();
    };
  }, [user]);

  // 2B. Real-Time Active Game Cues & LiveState Listeners (subcollection scoped to activeGameId)
  const activeGameVenue = activeGame?.venue;
  const activeGameSport = activeGame?.sport;
  useEffect(() => {
    if (!user || !activeGameId) return;

    const knownPath = gamePathByIdRef.current[activeGameId];
    const refs = getGameHierarchyRefs({
      id: activeGameId,
      venue: knownPath?.venue || activeGameVenue || 'Default Venue',
      sport: knownPath?.sport || activeGameSport || 'Basketball',
      venueId: knownPath?.venueId,
      sportId: knownPath?.sportId
    });

    const applyLiveData = (data) => {
      if (typeof data.countdownSeconds === 'number') setCountdownSeconds(data.countdownSeconds);
      if (typeof data.countdownPresetSeconds === 'number') setCountdownPresetSeconds(data.countdownPresetSeconds);
      if (typeof data.countdownRunning === 'boolean') setCountdownRunning(data.countdownRunning);
      if (data.countdownPresetLabel) setCountdownPresetLabel(data.countdownPresetLabel);
      if (data.countdownMode) setCountdownMode(data.countdownMode);
      if (typeof data.allowPaClockControl === 'boolean') setAllowPaClockControl(data.allowPaClockControl);
      if (data.activeAlert !== undefined) setActiveAlert(data.activeAlert);
      if (Array.isArray(data.alertLog)) setAlertLog(data.alertLog);
      if (Array.isArray(data.subQueue)) setSubQueue(data.subQueue);
      if (data.tracker) {
        setTrackerStateByGame((prev) => ({ ...prev, [activeGameId]: data.tracker }));
      }
    };

    const unsubCues =
      hierarchyModeRef.current === 'legacy'
        ? () => {}
        : onSnapshot(
            refs.cuesColRef,
            (snap) => {
              if (snap.empty) {
                cueIdsByGameRef.current[activeGameId] = [];
                return;
              }
              const loadedCues = snap.docs
                .map((d) => ({ ...d.data(), id: d.id }))
                .sort((a, b) => {
                  const ai = typeof a.orderIndex === 'number' ? a.orderIndex : Number.MAX_SAFE_INTEGER;
                  const bi = typeof b.orderIndex === 'number' ? b.orderIndex : Number.MAX_SAFE_INTEGER;
                  if (ai !== bi) return ai - bi;
                  return String(a.id).localeCompare(String(b.id));
                });
              cueIdsByGameRef.current[activeGameId] = loadedCues.map((c) => c.id);
              setGames((prev) =>
                prev.map((g) => (g.id === activeGameId ? { ...g, cues: loadedCues } : g))
              );
            },
            (err) => console.error('Firestore cues subcollection listener error:', err)
          );

    const liveStateTarget =
      hierarchyModeRef.current === 'legacy'
        ? doc(db, 'artifacts', appId, 'public', 'data', 'liveState', activeGameId)
        : refs.liveStateRef;

    const unsubLive = onSnapshot(
      liveStateTarget,
      (snap) => {
        if (snap.exists()) applyLiveData(snap.data());
      },
      (err) => {
        console.error('Firestore liveState listener error:', err);
        setCloudError(err?.code || err?.message || 'liveState error');
        setCloudStatus('error');
      }
    );

    return () => {
      unsubCues();
      unsubLive();
    };
  }, [user, activeGameId, activeGameVenue, activeGameSport, cloudSchemaMode]);

  // Helper to sync live state changes to Firestore
  const pushLiveState = (patch) => {
    if (!user || !activeGameId) return;
    if (hierarchyModeRef.current === 'legacy') {
      const legacyRef = doc(db, 'artifacts', appId, 'public', 'data', 'liveState', activeGameId);
      setDoc(legacyRef, patch, { merge: true }).catch((err) =>
        console.error('Failed to sync legacy liveState:', err)
      );
      return;
    }
    const knownPath = gamePathByIdRef.current[activeGameId];
    const refs = getGameHierarchyRefs({
      id: activeGameId,
      venue: knownPath?.venue || activeGame?.venue || 'Default Venue',
      sport: knownPath?.sport || activeGame?.sport || 'Basketball',
      venueId: knownPath?.venueId,
      sportId: knownPath?.sportId
    });
    setDoc(refs.liveStateRef, patch, { merge: true }).catch((err) =>
      console.error('Failed to sync liveState:', err)
    );
  };

  // Helper to atomically sync game metadata + individual cue subcollection docs
  const syncGameDoc = (gameObj) => {
    if (!user || !gameObj?.id) return;
    if (hierarchyModeRef.current === 'legacy') {
      const legacyRef = doc(db, 'artifacts', appId, 'public', 'data', 'games', gameObj.id);
      setDoc(legacyRef, gameObj, { merge: true }).catch((err) =>
        console.error('Failed to sync legacy game:', err)
      );
      return;
    }
    const prevCueIds = cueIdsByGameRef.current[gameObj.id] || [];
    const nextCueIds = Array.isArray(gameObj.cues)
      ? gameObj.cues.map((c) => c?.id).filter(Boolean)
      : [];
    const nextSet = new Set(nextCueIds);
    const removedCueIds = prevCueIds.filter((id) => !nextSet.has(id));
    cueIdsByGameRef.current[gameObj.id] = nextCueIds;

    const knownPath = gamePathByIdRef.current[gameObj.id];
    const targetGame = knownPath
      ? {
          ...gameObj,
          venueId: knownPath.venueId,
          sportId: knownPath.sportId
        }
      : gameObj;

    writeGameToHierarchy(targetGame, { includeCues: true, removedCueIds })
      .then((refs) => {
        if (refs) {
          gamePathByIdRef.current[gameObj.id] = {
            venueId: refs.venueId,
            sportId: refs.sportId,
            venue: refs.venueName,
            sport: refs.sportName
          };
        }
      })
      .catch((err) => console.error('Failed to sync game hierarchy:', err));
  };

  // Live Clock Tick
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setClockStr(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  // Countdown Clock Tick (Manual Mode)
  useEffect(() => {
    if (countdownMode !== 'manual' || !countdownRunning) return;
    if (countdownSeconds <= 0) {
      setCountdownRunning(false);
      return;
    }
    const timer = setInterval(() => {
      setCountdownSeconds((prev) => {
        if (prev <= 1) {
          setCountdownRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [countdownMode, countdownRunning, countdownSeconds]);

  const startCountdownPreset = (secs, label) => {
    setCountdownMode('manual');
    setCountdownPresetSeconds(secs);
    setCountdownSeconds(secs);
    setCountdownPresetLabel(label);
    setCountdownRunning(true);
    pushLiveState({
      countdownMode: 'manual',
      countdownPresetSeconds: secs,
      countdownSeconds: secs,
      countdownPresetLabel: label,
      countdownRunning: true
    });
  };

  const resetCountdownToPreset = () => {
    setCountdownMode('manual');
    setCountdownRunning(false);
    setCountdownSeconds(countdownPresetSeconds);
    pushLiveState({
      countdownMode: 'manual',
      countdownRunning: false,
      countdownSeconds: countdownPresetSeconds
    });
  };
  const updateTracker = (updater) => {
    const nextTracker = typeof updater === 'function' ? updater(tracker) : { ...tracker, ...updater };
    setTrackerStateByGame((prev) => ({
      ...prev,
      [activeGame.id]: nextTracker
    }));
    pushLiveState({ tracker: nextTracker });
  };

  const advancePeriodAndResetFouls = () => {
    const order =
      activeGame.format === 'quarters'
        ? ['Q1', 'Q2', 'Q3', 'Q4', 'OT']
        : ['1st Half', '2nd Half', 'OT'];
    const currentIdx = order.indexOf(tracker.period);
    const nextPeriod = currentIdx >= 0 && currentIdx < order.length - 1 ? order[currentIdx + 1] : 'OT';
    // NCAA Women's resets every quarter; Men's resets at 2nd Half (carries over to OT)
    const shouldResetFouls =
      activeGame.format === 'quarters'
        ? nextPeriod !== 'OT'
        : nextPeriod === '2nd Half';
    updateTracker((t) => ({
      ...t,
      period: nextPeriod,
      homePeriodFouls: shouldResetFouls ? 0 : t.homePeriodFouls,
      awayPeriodFouls: shouldResetFouls ? 0 : t.awayPeriodFouls
    }));
  };

  const addOtTimeout = (side) => {
    const key = side === 'home' ? 'homeFullUsed' : 'awayFullUsed';
    updateTracker((t) => ({
      ...t,
      [key]: [...t[key], false]
    }));
  };

  const addBenchTechnicalFoul = (side) => {
    const foulKey = side === 'home' ? 'homePeriodFouls' : 'awayPeriodFouls';
    const teamShort = side === 'home' ? activeGame.homeTeam.shortName : activeGame.awayTeam.shortName;
    const prevTeamFouls = tracker[foulKey] || 0;
    setFoulUndoStack((prev) => [
      ...prev.slice(-19),
      {
        gameId: activeGame.id,
        type: 'tech',
        side,
        prevTeamFouls,
        label: `${teamShort} +TECH`
      }
    ]);
    updateTracker((t) => ({
      ...t,
      [foulKey]: (t[foulKey] || 0) + 1
    }));
  };

  // Cue Execution Controls
  const setCueStatus = (cueId, status) => {
    const targetCue = activeGame.cues.find((c) => c.id === cueId);
    if (!targetCue || targetCue.status === status) return;
    const prevStatuses = Object.fromEntries(activeGame.cues.map((c) => [c.id, c.status]));
    setCueUndoStack((prev) => [
      ...prev.slice(-19),
      {
        gameId: activeGame.id,
        prevStatuses,
        label: `${targetCue.title} → ${status.toUpperCase()}`
      }
    ]);

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          cues: g.cues.map((c) => {
            if (c.id === cueId) return { ...c, status };
            if (status === 'live' && c.status === 'live') return { ...c, status: 'done' };
            return c;
          })
        };
        syncGameDoc(updated);
        return updated;
      })
    );
  };

  const advanceNextCue = () => {
    const cues = activeGame.cues;
    const liveIdx = cues.findIndex((c) => c.status === 'live');
    const nextQueuedIdx =
      liveIdx >= 0
        ? cues.findIndex((c, idx) => idx > liveIdx && c.status === 'queued')
        : cues.findIndex((c) => c.status === 'queued');
    if (liveIdx < 0 && nextQueuedIdx < 0) return;

    const prevStatuses = Object.fromEntries(cues.map((c) => [c.id, c.status]));
    const nextTitle = nextQueuedIdx >= 0 ? cues[nextQueuedIdx].title : 'Done';
    setCueUndoStack((prev) => [
      ...prev.slice(-19),
      {
        gameId: activeGame.id,
        prevStatuses,
        label: `Advance → ${nextTitle}`
      }
    ]);

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = {
          ...g,
          cues: g.cues.map((c, idx) => {
            if (idx === liveIdx) return { ...c, status: 'done' };
            if (idx === nextQueuedIdx) return { ...c, status: 'live' };
            return c;
          })
        };
        syncGameDoc(updated);
        return updated;
      })
    );
  };

  const latestCueUndo = [...cueUndoStack].reverse().find((item) => item.gameId === activeGame.id) || null;

  const undoLastCue = () => {
    if (!latestCueUndo) return;
    const entryIdx = cueUndoStack.lastIndexOf(latestCueUndo);
    setCueUndoStack((prev) => prev.filter((_, idx) => idx !== entryIdx));

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== latestCueUndo.gameId) return g;
        const updated = {
          ...g,
          cues: g.cues.map((c) =>
            latestCueUndo.prevStatuses[c.id]
              ? { ...c, status: latestCueUndo.prevStatuses[c.id] }
              : c
          )
        };
        syncGameDoc(updated);
        return updated;
      })
    );
  };

  const togglePromoReady = (cueId) => {
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        return {
          ...g,
          cues: g.cues.map((c) =>
            c.id === cueId ? { ...c, promoReady: !c.promoReady } : c
          )
        };
      })
    );
  };

  const moveCue = (cueId, direction) => {
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const idx = g.cues.findIndex((c) => c.id === cueId);
        if (idx < 0) return g;
        const cuePhase = g.cues[idx].phase;
        let targetIdx = idx + direction;
        while (targetIdx >= 0 && targetIdx < g.cues.length && g.cues[targetIdx].phase !== cuePhase) {
          targetIdx += direction;
        }
        if (targetIdx < 0 || targetIdx >= g.cues.length) return g;
        const updatedCues = [...g.cues];
        [updatedCues[idx], updatedCues[targetIdx]] = [updatedCues[targetIdx], updatedCues[idx]];
        const updatedGame = { ...g, cues: updatedCues };
        syncGameDoc(updatedGame);
        return updatedGame;
      })
    );
  };

  const deleteCue = (cueId) => {
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updatedGame = { ...g, cues: g.cues.filter((c) => c.id !== cueId) };
        syncGameDoc(updatedGame);
        return updatedGame;
      })
    );
  };

  const saveCueModal = (cueData) => {
    const offsetSec = parseTipOffsetSeconds(cueData.trigger);
    const { durationInput, ...restCueData } = cueData;
    const parsedDur =
      durationInput !== undefined
        ? parseDurationInput(durationInput)
        : typeof cueData.durationSec === 'number' && cueData.durationSec > 0
        ? cueData.durationSec
        : null;
    const normalizedCue = {
      ...restCueData,
      trigger: offsetSec !== null ? formatTipOffsetLabel(offsetSec) : restCueData.trigger,
      durationSec: parsedDur || null
    };
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updatedCues = isNewCueModal
          ? [
              ...g.cues,
              {
                ...normalizedCue,
                id: `cue-${Date.now()}`,
                status: 'queued',
                promoReady: false
              }
            ]
          : g.cues.map((c) => (c.id === normalizedCue.id ? normalizedCue : c));
        const updatedGame = { ...g, cues: updatedCues };
        syncGameDoc(updatedGame);
        return updatedGame;
      })
    );
    setEditingCue(null);
    setIsNewCueModal(false);
  };

  const syncLibraryItems = (items) => {
    if (!user) return;
    setDoc(
      doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'library'),
      { items, updatedAt: Date.now() },
      { merge: true }
    ).catch((err) => console.error('syncLibraryItems error:', err));
  };

  const syncVideoZones = (zones) => {
    if (!user) return;
    setDoc(
      doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'videoZones'),
      { zones, updatedAt: Date.now() },
      { merge: true }
    ).catch((err) => console.error('syncVideoZones error:', err));
  };

  const syncQuickNotes = (notes) => {
    if (!user) return;
    setDoc(
      doc(db, 'artifacts', appId, 'public', 'data', 'settings', 'quickNotes'),
      { notes, updatedAt: Date.now() },
      { merge: true }
    ).catch((err) => console.error('syncQuickNotes error:', err));
  };

  const addQuickNote = (text) => {
    const cleaned = (text || '').trim();
    if (!cleaned || quickNotes.includes(cleaned)) return;
    const next = [...quickNotes, cleaned];
    setQuickNotes(next);
    syncQuickNotes(next);
    setNewQuickNoteInput('');
  };

  const removeQuickNote = (idx) => {
    const next = quickNotes.filter((_, i) => i !== idx);
    setQuickNotes(next);
    syncQuickNotes(next);
  };

  const resetQuickNotes = () => {
    const next = [...DEFAULT_QUICK_PA_NOTES];
    setQuickNotes(next);
    syncQuickNotes(next);
  };

  const openZonesModal = () => {
    setZonesDraft([...boardZones]);
    setNewZoneInput('');
    setIsZonesModalOpen(true);
  };

  const saveZonesConfig = () => {
    const cleaned = zonesDraft.map((z) => (z || '').trim()).filter(Boolean);
    const unique = cleaned.filter((z, idx) => cleaned.indexOf(z) === idx);
    if (unique.length === 0) return;
    setBoardZones(unique);
    syncVideoZones(unique);
    setIsZonesModalOpen(false);
  };

  const openNewLibraryItem = () => {
    setIsNewLibItem(true);
    setEditingLibItem({
      id: `lib-${Date.now()}`,
      sport: activeGame.sport || 'All Sports',
      category: 'Sponsor Read',
      title: '',
      trigger: 'Media TO / Dead Ball',
      broadcastRead: false,
      paScript: '',
      boardRoutes: [],
      audio: '',
      lighting: '',
      broadcast: '',
      promoNotes: '',
      bandCue: ''
    });
  };

  const openEditLibraryItem = (item) => {
    setIsNewLibItem(false);
    setEditingLibItem({
      ...item,
      boardRoutes: (item.boardRoutes || []).map((r, i) => ({
        ...r,
        id: r.id || `lr-${Date.now()}-${i}`
      }))
    });
  };

  const saveLibraryItem = (e) => {
    e?.preventDefault();
    if (!editingLibItem || !editingLibItem.title.trim()) return;
    const cleaned = {
      ...editingLibItem,
      title: editingLibItem.title.trim(),
      trigger: editingLibItem.trigger?.trim() || 'Dead Ball',
      boardRoutes: (editingLibItem.boardRoutes || []).filter((r) => r.slate?.trim())
    };
    const nextList = isNewLibItem
      ? [cleaned, ...readLibrary]
      : readLibrary.map((it) => (it.id === cleaned.id ? cleaned : it));
    setReadLibrary(nextList);
    syncLibraryItems(nextList);
    setEditingLibItem(null);
    setIsNewLibItem(false);
  };

  const deleteLibraryItem = (itemId) => {
    const nextList = readLibrary.filter((it) => it.id !== itemId);
    setReadLibrary(nextList);
    syncLibraryItems(nextList);
  };

  // Insert from Reusable Read Library
  const insertFromLibrary = (item) => {
    const newCue = {
      id: `cue-${Date.now()}`,
      phase: insertTargetPhase,
      trigger: item.trigger,
      title: item.title,
      status: 'queued',
      broadcastRead: !!item.broadcastRead,
      promoReady: false,
      paScript: item.paScript || '',
      boardRoutes: (item.boardRoutes || []).map((r, i) => ({
        ...r,
        id: `br-${Date.now()}-${i}`
      })),
      audio: item.audio || '',
      lighting: item.lighting || '',
      broadcast: item.broadcast || '',
      promoNotes: item.promoNotes || '',
      bandCue: item.bandCue || ''
    };

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;
        const updated = { ...g, cues: [...g.cues, newCue] };
        syncGameDoc(updated);
        return updated;
      })
    );
    setIsLibraryOpen(false);
  };

  // Save current cue to Reusable Library
  const saveCueToLibrary = (cue) => {
    const entry = {
      id: `lib-${Date.now()}`,
      sport: activeGame.sport,
      category: 'Saved Template',
      title: cue.title,
      trigger: cue.trigger,
      broadcastRead: !!cue.broadcastRead,
      paScript: cue.paScript || '',
      boardRoutes: cue.boardRoutes || [],
      audio: cue.audio || '',
      lighting: cue.lighting || '',
      broadcast: cue.broadcast || '',
      promoNotes: cue.promoNotes || '',
      bandCue: cue.bandCue || ''
    };
    const nextList = [entry, ...readLibrary];
    setReadLibrary(nextList);
    syncLibraryItems(nextList);
    setIsLibraryOpen(true);
  };

  const escapeHtml = (str = '') =>
    String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const buildPrintablePacketHtml = () => {
    const roleMeta = ROLES.find((r) => r.id === printRole) || ROLES[0];
    const homeColors = getTeamColors('home');
    const awayColors = getTeamColors('away');
    const cues = activeGame.cues || [];

    const filteredCues = cues.filter((c) => {
      if (printRole === 'pa') return Boolean(c.paScript?.trim());
      if (printRole === 'board') return (c.boardRoutes || []).some((r) => r.slate?.trim());
      if (printRole === 'musicstats') return Boolean(c.audio?.trim());
      if (printRole === 'promo') return Boolean(c.promoNotes?.trim());
      if (printRole === 'band') return Boolean(c.bandCue?.trim());
      if (printRole === 'broadcast') return Boolean(c.broadcast?.trim() || c.broadcastRead);
      return true;
    });

    const formatRoutes = (routes = []) =>
      routes
        .filter((r) => r.slate?.trim())
        .map((r) => `<div><strong>${escapeHtml(r.zone)}:</strong> ${escapeHtml(r.slate)}</div>`)
        .join('');

    const rowsHtml = filteredCues
      .map((c) => {
        const triggerCell = `<td class="mono nowrap">${escapeHtml(resolveCueTriggerDisplay(c, activeGame.tipTime))}<div class="phase">${escapeHtml(c.phase || '')}</div></td>`;
        const titleCell = `<td><strong>${escapeHtml(c.title || '')}</strong>${c.broadcastRead ? '<div class="tag">SIMULCAST</div>' : ''}</td>`;
        if (printRole === 'pa') {
          return `<tr>${triggerCell}${titleCell}<td class="script">${escapeHtml(c.paScript || '')}</td></tr>`;
        }
        if (printRole === 'board') {
          return `<tr>${triggerCell}${titleCell}<td>${formatRoutes(c.boardRoutes)}</td></tr>`;
        }
        if (printRole === 'musicstats') {
          return `<tr>${triggerCell}${titleCell}<td>${escapeHtml(c.audio || '')}</td></tr>`;
        }
        if (printRole === 'promo') {
          return `<tr><td class="check">☐</td>${triggerCell}${titleCell}<td>${escapeHtml(c.promoNotes || '')}</td></tr>`;
        }
        if (printRole === 'band') {
          return `<tr>${triggerCell}${titleCell}<td><strong>${escapeHtml(c.bandCue || '')}</strong></td></tr>`;
        }
        if (printRole === 'broadcast') {
          return `<tr>${triggerCell}${titleCell}<td>${escapeHtml(c.broadcast || '')}</td></tr>`;
        }
        // Producer Master full table
        return `<tr>
          ${triggerCell}
          ${titleCell}
          <td class="script small">${escapeHtml(c.paScript || '')}</td>
          <td class="small">${formatRoutes(c.boardRoutes)}</td>
          <td class="small">${[
            c.audio ? `<div><strong>Audio:</strong> ${escapeHtml(c.audio)}</div>` : '',
            c.lighting ? `<div><strong>Lights:</strong> ${escapeHtml(c.lighting)}</div>` : '',
            c.broadcast ? `<div><strong>Bcast:</strong> ${escapeHtml(c.broadcast)}</div>` : '',
            c.promoNotes ? `<div><strong>Promo:</strong> ${escapeHtml(c.promoNotes)}</div>` : '',
            c.bandCue ? `<div><strong>Band:</strong> ${escapeHtml(c.bandCue)}</div>` : ''
          ].join('')}</td>
        </tr>`;
      })
      .join('');

    let headCols = '';
    if (printRole === 'producer') {
      headCols = '<th>Trigger</th><th>Cue</th><th>PA Script</th><th>Board / TV Routes</th><th>Dept Notes</th>';
    } else if (printRole === 'promo') {
      headCols = '<th>Done</th><th>Trigger</th><th>Cue</th><th>Promo Crew Notes</th>';
    } else if (printRole === 'pa') {
      headCols = '<th>Trigger</th><th>Cue</th><th>Spoken PA Script</th>';
    } else if (printRole === 'board') {
      headCols = '<th>Trigger</th><th>Cue</th><th>Slate → Zone Routes</th>';
    } else if (printRole === 'musicstats') {
      headCols = '<th>Trigger</th><th>Cue</th><th>Audio / Music Cue</th>';
    } else if (printRole === 'band') {
      headCols = '<th>Trigger</th><th>Cue</th><th>Band Instruction</th>';
    } else {
      headCols = '<th>Trigger</th><th>Cue</th><th>Broadcast / Stream Cue</th>';
    }

    const renderTeamTable = (team, colors, label) => {
      const rows = (team.roster || [])
        .map(
          (p) => `<tr>
            <td class="mono">${p.starter ? `★${p.starterOrder || ''}` : ''}</td>
            <td class="mono"><strong>#${escapeHtml(p.num)}</strong></td>
            <td><strong>${escapeHtml(p.name)}</strong></td>
            <td>${escapeHtml(p.pos || '')}</td>
            <td>${escapeHtml(p.classYear || '')}</td>
            <td class="mono">${escapeHtml(p.height || '')}</td>
            <td>${escapeHtml(p.hometown || '')}</td>
            <td class="mono small">${escapeHtml(p.pronunciation || '')}</td>
          </tr>`
        )
        .join('');
      return `
        <div class="team-card">
          <div class="team-head" style="background:${escapeHtml(colors.primary)}; color:#fff;">
            <span>${label}: ${escapeHtml(team.name)}</span>
            ${team.headCoach ? `<span class="coach">HC: ${escapeHtml(team.headCoach)}${team.assistants ? ` • Asst: ${escapeHtml(team.assistants)}` : ''}</span>` : ''}
          </div>
          <table>
            <thead><tr><th>★</th><th>#</th><th>Name</th><th>Pos</th><th>Cl</th><th>Ht</th><th>Hometown</th><th>Pronunciation</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="8">No players listed.</td></tr>'}</tbody>
          </table>
        </div>`;
    };

    const off = activeGame.officials || {};
    const officialsBar = [off.referee ? `Ref: ${escapeHtml(off.referee)}` : '', off.umpire1 ? `U1: ${escapeHtml(off.umpire1)}` : '', off.umpire2 ? `U2: ${escapeHtml(off.umpire2)}` : '']
      .filter(Boolean)
      .join(' &nbsp;•&nbsp; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(activeGame.shortTitle)} — ${escapeHtml(roleMeta.short)} Packet</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 24px; background: #fff; }
  .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 2px solid #043371; }
  .print-btn { background: #CC4E00; color: #fff; border: 0; border-radius: 8px; padding: 8px 16px; font-weight: 800; cursor: pointer; }
  h1 { margin: 0; font-size: 22px; }
  .meta { font-size: 12px; color: #475569; margin-top: 3px; }
  h2 { font-size: 14px; text-transform: uppercase; letter-spacing: .06em; color: #043371; margin: 20px 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 16px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; vertical-align: top; text-align: left; }
  th { background: #f1f5f9; font-weight: 800; text-transform: uppercase; font-size: 10px; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .nowrap { white-space: nowrap; }
  .phase { font-size: 9px; text-transform: uppercase; color: #64748b; margin-top: 2px; }
  .script { white-space: pre-line; line-height: 1.45; }
  .small { font-size: 10px; }
  .check { text-align: center; font-size: 16px; width: 32px; }
  .tag { display: inline-block; margin-top: 3px; padding: 1px 5px; background: #f3e8ff; color: #6b21a8; border-radius: 4px; font-size: 9px; font-weight: 800; }
  .lineup-box { background: #f8fafc; border: 1px solid #cbd5e1; border-left: 4px solid #CC4E00; padding: 12px; white-space: pre-line; font-size: 12px; line-height: 1.5; margin-bottom: 16px; }
  .team-card { margin-bottom: 16px; break-inside: avoid; }
  .team-head { display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; font-weight: 800; font-size: 12px; border-radius: 6px 6px 0 0; }
  .coach { font-weight: 600; font-size: 10px; opacity: 0.92; }
  @media print { .no-print { display: none !important; } body { margin: 12px; } }
</style>
</head>
<body>
  <div class="toolbar">
    <div>
      <h1>${escapeHtml(activeGame.title)}</h1>
      <div class="meta">${escapeHtml(activeGame.venue)} • ${escapeHtml(activeGame.sport)} • Tip ${escapeHtml(activeGame.tipTime)} • Role: <strong>${escapeHtml(roleMeta.label)}</strong> (${filteredCues.length} cues)</div>
    </div>
    <button class="print-btn no-print" onclick="window.print()">Print / Save PDF</button>
  </div>

  <h2>Cue Sheet (${escapeHtml(roleMeta.short)})</h2>
  <table>
    <thead><tr>${headCols}</tr></thead>
    <tbody>${rowsHtml || '<tr><td colspan="5">No cues populated for this role.</td></tr>'}</tbody>
  </table>

  ${printIncludeLineups && generatedLineupData.fullScript ? `<h2>Auto-Built Starting Lineups Read</h2><div class="lineup-box">${escapeHtml(generatedLineupData.fullScript)}</div>` : ''}

  ${printIncludeRosters ? `
    <h2>Rosters &amp; Pronunciations</h2>
    ${officialsBar ? `<div class="meta" style="margin-bottom:8px;"><strong>Officials:</strong> ${officialsBar}</div>` : ''}
    ${renderTeamTable(activeGame.homeTeam, homeColors, 'HOME')}
    ${renderTeamTable(activeGame.awayTeam, awayColors, 'VISITOR')}
  ` : ''}
</body>
</html>`;
  };

  const openPrintPacketWindow = () => {
    const html = buildPrintablePacketHtml();
    const win = window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    } else {
      downloadPrintPacketHtml();
    }
  };

  const downloadPrintPacketHtml = () => {
    const html = buildPrintablePacketHtml();
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(activeGame.shortTitle || 'gameday').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${printRole}-packet.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Send Control Room Note -> Pop-Up Alert (+ append to Alert History Log)
  const dispatchControlRoomNote = (customMsg = noteText, target = noteTarget) => {
    if (!customMsg.trim()) return;
    const alertObj = {
      id: `alert-${Date.now()}`,
      fromRole: activeRole,
      target,
      text: customMsg.trim(),
      sentAt: clockStr || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      acknowledged: false,
      ackBy: null,
      ackAt: null,
      replyText: ''
    };
    const nextLog = [alertObj, ...alertLog].slice(0, 50);
    setActiveAlert(alertObj);
    setAlertLog(nextLog);
    pushLiveState({ activeAlert: alertObj, alertLog: nextLog });
    setNoteText('');
    setIsSendNoteOpen(false);
  };

  const acknowledgeAlert = (replyText = '') => {
    if (!activeAlert) return;
    const stamp = clockStr || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const updatedAlert = {
      ...activeAlert,
      acknowledged: true,
      ackBy: activeRole,
      ackAt: stamp,
      replyText: replyText || activeAlert.replyText || ''
    };
    const nextLog = alertLog.some((entry) => entry.id === updatedAlert.id)
      ? alertLog.map((entry) => (entry.id === updatedAlert.id ? updatedAlert : entry))
      : [updatedAlert, ...alertLog].slice(0, 50);
    setActiveAlert(updatedAlert);
    setAlertLog(nextLog);
    pushLiveState({ activeAlert: updatedAlert, alertLog: nextLog });
  };

  const clearAlertLog = () => {
    setAlertLog([]);
    pushLiveState({ alertLog: [] });
  };

  const duplicateGame = (sourceGame) => {
    const ts = Date.now();
    const copyId = `game-${ts}`;
    const clonedCues = (sourceGame.cues || []).map((c, idx) => ({
      ...c,
      id: `cue-${ts}-${idx}`,
      status: 'queued',
      promoReady: false,
      boardRoutes: (c.boardRoutes || []).map((r, rIdx) => ({
        ...r,
        id: `br-${ts}-${idx}-${rIdx}`
      }))
    }));
    const resetRoster = (roster = [], prefix) =>
      roster.map((p, idx) => ({
        ...p,
        id: `${prefix}-${ts}-${idx}`,
        fouls: 0
      }));
    const duplicated = {
      ...sourceGame,
      id: copyId,
      title: `${sourceGame.title} (Copy)`,
      shortTitle: `${sourceGame.shortTitle || sourceGame.title} (Copy)`,
      archived: false,
      cues: clonedCues,
      homeTeam: {
        ...sourceGame.homeTeam,
        roster: resetRoster(sourceGame.homeTeam?.roster, 'h')
      },
      awayTeam: {
        ...sourceGame.awayTeam,
        roster: resetRoster(sourceGame.awayTeam?.roster, 'a')
      }
    };
    setGames((prev) => [duplicated, ...prev]);
    syncGameDoc(duplicated);
    setActiveGameId(copyId);
  };

  const toggleArchiveGame = (gameId) => {
    const target = games.find((g) => g.id === gameId);
    if (!target) return;
    const nextArchived = !target.archived;
    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== gameId) return g;
        const updated = { ...g, archived: nextArchived };
        syncGameDoc(updated);
        return updated;
      })
    );
    if (nextArchived && activeGameId === gameId) {
      const nextActive = games.find((g) => g.id !== gameId && !g.archived);
      if (nextActive) setActiveGameId(nextActive.id);
    }
  };

  // Create New Game from Launchpad Wizard
  const handleCreateNewGame = () => {
    if (!newGameForm.awayName.trim()) return;
    const id = `game-${Date.now()}`;
    const gameTitle =
      newGameForm.title.trim() ||
      `${newGameForm.sport} vs. ${newGameForm.awayName.trim()}`;
    const shortTitle =
      newGameForm.shortTitle.trim() ||
      `${newGameForm.homeShort} vs. ${newGameForm.awayShort || newGameForm.awayName.slice(0, 4).toUpperCase()}`;

    const newGame = {
      id,
      venue: newGameForm.venue,
      sport: newGameForm.sport,
      title: gameTitle,
      shortTitle,
      format: newGameForm.format,
      tipTime: newGameForm.tipTime,
      homeTeam: {
        name: newGameForm.homeName,
        shortName: newGameForm.homeShort,
        roster: []
      },
      awayTeam: {
        name: newGameForm.awayName.trim(),
        shortName: (newGameForm.awayShort || newGameForm.awayName.slice(0, 4)).toUpperCase(),
        roster: []
      },
      cues: (() => {
        const stamp = Date.now();
        const isLineupItem = (c) =>
          Boolean(c.lineupGroup) || (c.title || '').toLowerCase().includes('lineup');
        const firstLineupIdx = activeGame.cues.findIndex(isLineupItem);
        const nonLineup = activeGame.cues
          .filter((c) => !isLineupItem(c))
          .map((c, idx) => ({
            ...c,
            id: `c-${stamp}-${idx}`,
            status: 'queued',
            promoReady: false
          }));
        const placeholderCue = {
          id: `cue-lineup-placeholder-${stamp}`,
          phase: 'pregame',
          trigger: '-03:00',
          title: 'Starting Lineups (Placeholder)',
          status: 'queued',
          broadcastRead: true,
          promoReady: false,
          durationSec: 120,
          paScript: 'Placeholder — move with ↑/↓ arrows, then click "Push Individual Lineup Cues" in Rosters & Timeouts.',
          boardRoutes: [{ id: `br-ph-${stamp}`, slate: 'GFX: Starting Lineups (TBD)', zone: boardZones[0] || 'Main Board' }],
          audio: 'Intro Bed',
          lighting: 'Intros Blackout + Spot',
          broadcast: 'Starter Lower-Third Cards',
          promoNotes: '',
          bandCue: ''
        };
        let insertIdx = firstLineupIdx;
        if (insertIdx < 0) {
          const anthemIdx = nonLineup.findIndex((c) => (c.title || '').toLowerCase().includes('anthem'));
          insertIdx = anthemIdx >= 0 ? anthemIdx + 1 : 0;
        } else {
          insertIdx = Math.min(firstLineupIdx, nonLineup.length);
        }
        return [
          ...nonLineup.slice(0, insertIdx),
          placeholderCue,
          ...nonLineup.slice(insertIdx)
        ];
      })()
    };

    setGames((prev) => [newGame, ...prev]);
    syncGameDoc(newGame);
    setActiveGameId(id);
    setIsNewGameModalOpen(false);
    setShowLaunchpad(false);
  };

  const pushGeneratedLineupToCue = () => {
    const primaryZone = boardZones[0] || 'Main Board';
    const stamp = Date.now();
    const awayName = activeGame.awayTeam.name || 'Visitors';
    const awayShort = activeGame.awayTeam.shortName || 'VIS';
    const homeName = activeGame.homeTeam.name || 'Home';
    const homeShort = activeGame.homeTeam.shortName || 'HOME';

    setGames((prev) =>
      prev.map((g) => {
        if (g.id !== activeGame.id) return g;

        const isReplaceableLineupCue = (c) =>
          Boolean(c.lineupGroup) ||
          (c.title || '').toLowerCase().includes('lineup');

        // Anchor trigger inherits from an existing lineup cue if offset-based, else '-03:00'
        const existingFirst = g.cues.find(isReplaceableLineupCue);
        const existingOffset = existingFirst ? parseTipOffsetSeconds(existingFirst.trigger) : null;
        const anchorTrigger = existingOffset !== null ? formatTipOffsetLabel(existingOffset) : '-03:00';

        // Build individual cue lines for starters, coaches, and officials
        const generatedCues = [];

        generatedLineupData.awayEntries.forEach(({ player: p, index }, arrIdx) => {
          const isFirst = arrIdx === 0;
          const total = generatedLineupData.awayEntries.length;
          const posSuffix = p.pos ? ` (${p.pos})` : '';
          generatedCues.push({
            id: `cue-lu-vis-${index + 1}-${stamp}`,
            phase: 'pregame',
            lineupGroup: 'visitor',
            trigger: anchorTrigger,
            title: `Visitor Starter ${index + 1}/${total} — #${p.num} ${p.name}`,
            status: 'queued',
            broadcastRead: true,
            promoReady: false,
            paScript: isFirst
              ? `First, for the visiting ${awayName}:\n\n${generatedLineupData.awayLines[arrIdx]}`
              : generatedLineupData.awayLines[arrIdx],
            boardRoutes: [
              {
                id: `br-lu-vis-${index + 1}-${stamp}`,
                slate: `GFX: ${awayShort} #${p.num} ${p.name}${posSuffix}`,
                zone: primaryZone
              }
            ],
            audio: isFirst ? 'Visitor Intro Bed' : '',
            lighting: isFirst ? 'Intros Blackout + Spot' : '',
            broadcast: `${awayShort} Starter LT: #${p.num} ${p.name}`,
            promoNotes: '',
            bandCue: ''
          });
        });

        if (generatedLineupData.awayCoachLine) {
          const coachName = activeGame.awayTeam.headCoach || 'Head Coach';
          generatedCues.push({
            id: `cue-lu-vis-coach-${stamp}`,
            phase: 'pregame',
            lineupGroup: 'visitor',
            trigger: anchorTrigger,
            title: `Visitor Head Coach — ${coachName}`,
            status: 'queued',
            broadcastRead: true,
            promoReady: false,
            paScript: generatedLineupData.awayCoachLine,
            boardRoutes: [
              {
                id: `br-lu-vis-coach-${stamp}`,
                slate: `GFX: ${awayShort} Head Coach — ${coachName}${activeGame.awayTeam.headCoachSeason ? ` (${activeGame.awayTeam.headCoachSeason})` : ''}`,
                zone: primaryZone
              }
            ],
            audio: '',
            lighting: '',
            broadcast: `${awayShort} Coach LT: ${coachName}`,
            promoNotes: '',
            bandCue: ''
          });
        }

        generatedLineupData.homeEntries.forEach(({ player: p, index }, arrIdx) => {
          const isFirst = arrIdx === 0;
          const total = generatedLineupData.homeEntries.length;
          const isLast = arrIdx === total - 1;
          const posSuffix = p.pos ? ` (${p.pos})` : '';
          generatedCues.push({
            id: `cue-lu-home-${index + 1}-${stamp}`,
            phase: 'pregame',
            lineupGroup: 'home',
            trigger: anchorTrigger,
            title: `Home Starter ${index + 1}/${total} — #${p.num} ${p.name}`,
            status: 'queued',
            broadcastRead: true,
            promoReady: false,
            paScript: isFirst
              ? `And now, the starting lineup for YOUR ${homeName}:\n\n${generatedLineupData.homeLines[arrIdx]}`
              : generatedLineupData.homeLines[arrIdx],
            boardRoutes: [
              {
                id: `br-lu-home-${index + 1}-${stamp}`,
                slate: `GFX: ${homeShort} #${p.num} ${p.name}${posSuffix}`,
                zone: primaryZone
              }
            ],
            audio: isFirst ? 'Home Intro Beat' : '',
            lighting: isFirst ? 'Intros Spot + Pulse' : '',
            broadcast: `${homeShort} Starter LT: #${p.num} ${p.name}`,
            promoNotes: '',
            bandCue: isLast ? 'Fight Song after final starter' : ''
          });
        });

        if (generatedLineupData.homeCoachLine) {
          const coachName = activeGame.homeTeam.headCoach || 'Head Coach';
          generatedCues.push({
            id: `cue-lu-home-coach-${stamp}`,
            phase: 'pregame',
            lineupGroup: 'home',
            trigger: anchorTrigger,
            title: `Home Head Coach — ${coachName}`,
            status: 'queued',
            broadcastRead: true,
            promoReady: false,
            paScript: generatedLineupData.homeCoachLine,
            boardRoutes: [
              {
                id: `br-lu-home-coach-${stamp}`,
                slate: `GFX: ${homeShort} Head Coach — ${coachName}${activeGame.homeTeam.headCoachSeason ? ` (${activeGame.homeTeam.headCoachSeason})` : ''}`,
                zone: primaryZone
              }
            ],
            audio: '',
            lighting: '',
            broadcast: `${homeShort} Coach LT: ${coachName}`,
            promoNotes: '',
            bandCue: ''
          });
        }

        if (generatedLineupData.officialsLine) {
          generatedCues.push({
            id: `cue-lu-officials-${stamp}`,
            phase: 'pregame',
            lineupGroup: 'officials',
            trigger: anchorTrigger,
            title: 'Officials',
            status: 'queued',
            broadcastRead: true,
            promoReady: false,
            paScript: generatedLineupData.officialsLine,
            boardRoutes: [
              {
                id: `br-lu-officials-${stamp}`,
                slate: 'GFX: Officials Crew',
                zone: primaryZone
              }
            ],
            audio: '',
            lighting: '',
            broadcast: 'Officials Lower-Third',
            promoNotes: '',
            bandCue: ''
          });
        }

        if (generatedCues.length === 0) return g;

        // Replace previous lineupGroup cues (or legacy combined 'lineup' cue) in place
        const firstReplaceIdx = g.cues.findIndex(isReplaceableLineupCue);
        const remaining = g.cues.filter((c) => !isReplaceableLineupCue(c));
        let insertIdx = firstReplaceIdx;
        if (insertIdx < 0) {
          const anthemIdx = remaining.findIndex((c) =>
            (c.title || '').toLowerCase().includes('anthem')
          );
          insertIdx = anthemIdx >= 0 ? anthemIdx + 1 : 0;
        } else {
          insertIdx = Math.min(firstReplaceIdx, remaining.length);
        }

        const updatedCues = [
          ...remaining.slice(0, insertIdx),
          ...generatedCues,
          ...remaining.slice(insertIdx)
        ];
        const updated = { ...g, cues: updatedCues };
        syncGameDoc(updated);
        return updated;
      })
    );
    setLineupSyncBanner(true);
    setTimeout(() => setLineupSyncBanner(false), 3000);
  };

  // Dead-Ball Substitution Queue Handlers
  const queueSubstitution = (side, playerInObj, playerOutObj = null) => {
    if (!playerInObj) return;
    const team = side === 'home' ? activeGame.homeTeam : activeGame.awayTeam;
    const newSub = {
      id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      side,
      teamShort: team.shortName,
      playerIn: {
        id: playerInObj.id,
        num: playerInObj.num,
        name: playerInObj.name,
        pronunciation: playerInObj.pronunciation || ''
      },
      playerOut: playerOutObj
        ? {
            id: playerOutObj.id,
            num: playerOutObj.num,
            name: playerOutObj.name,
            pronunciation: playerOutObj.pronunciation || ''
          }
        : null,
      notifyVideo: subTargetVideo,
      notifyMusic: subTargetMusic,
      notifyStats: subTargetStats,
      queuedAt: `${tracker.period} • ${clockStr || 'Live'}`
    };

    setSubQueue((prev) => [...prev, newSub]);
    setSubBuilderInId('');
    setSubBuilderOutId('');
  };

  const clearReadSubstitution = (subId) => {
    const target = subQueue.find((s) => s.id === subId);
    if (target) {
      setAnnouncedSubsLog((prev) => [
        {
          ...target,
          announcedAt: clockStr || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        },
        ...prev
      ]);
    }
    setSubQueue((prev) => prev.filter((s) => s.id !== subId));
  };

  const toggleTimeoutPip = (side, type, index) => {
    const key =
      side === 'home'
        ? type === 'full'
          ? 'homeFullUsed'
          : 'homeThirtyUsed'
        : type === 'full'
        ? 'awayFullUsed'
        : 'awayThirtyUsed';

    updateTracker((t) => {
      const next = [...t[key]];
      next[index] = !next[index];
      return { ...t, [key]: next };
    });
  };

  // Filtered Cues by Phase
  const phaseCues = useMemo(() => {
    return activeGame.cues.filter(
      (c) => activePhase === 'all' || c.phase === activePhase
    );
  }, [activeGame.cues, activePhase]);

  const liveCue = activeGame.cues.find((c) => c.status === 'live');
  const nextQueuedCue = useMemo(() => {
    const liveIdx = activeGame.cues.findIndex((c) => c.status === 'live');
    if (liveIdx >= 0) {
      return activeGame.cues.find((c, idx) => idx > liveIdx && c.status === 'queued');
    }
    return activeGame.cues.find((c) => c.status === 'queued');
  }, [activeGame.cues]);

  const homeBonus = getBonusStatus(tracker.homePeriodFouls);
  const awayBonus = getBonusStatus(tracker.awayPeriodFouls);
  const periodOptions =
    activeGame.format === 'quarters'
      ? ['Q1', 'Q2', 'Q3', 'Q4', 'OT']
      : ['1st Half', '2nd Half', 'OT'];

  const shouldShowAlertOnCurrentRole =
    activeAlert &&
    !activeAlert.acknowledged &&
    (activeAlert.target === 'all' || activeAlert.target === activeRole);

  const filteredLibrary = useMemo(() => {
    return readLibrary.filter((item) => {
      const matchesCat =
        libraryCategory === 'All' || item.category === libraryCategory;
      const q = librarySearch.toLowerCase();
      const matchesSearch =
        !q ||
        item.title.toLowerCase().includes(q) ||
        item.paScript.toLowerCase().includes(q) ||
        item.sport.toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });
  }, [readLibrary, libraryCategory, librarySearch]);

  // Reusable PA Foul & Timeout Sidecar Component
  const renderPaFoulTimeoutSidecar = () => {
    const currentTeam = rosterTab === 'home' ? activeGame.homeTeam : activeGame.awayTeam;
    const isHome = rosterTab === 'home';
    const fullUsed = isHome ? tracker.homeFullUsed : tracker.awayFullUsed;
    const thirtyUsed = isHome ? tracker.homeThirtyUsed : tracker.awayThirtyUsed;
    const periodFouls = isHome ? tracker.homePeriodFouls : tracker.awayPeriodFouls;
    const bonus = isHome ? homeBonus : awayBonus;

    return (
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-orange-400">
              PA Sidecar
            </div>
            <h3 className="text-sm font-black text-white">Fouls &amp; Timeouts</h3>
          </div>
          <div className="flex gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              onClick={() => setRosterTab('home')}
              style={rosterTab === 'home' ? { backgroundColor: getTeamColors('home').primary } : undefined}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-black cursor-pointer ${
                rosterTab === 'home' ? 'text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {activeGame.homeTeam.shortName}
            </button>
            <button
              onClick={() => setRosterTab('away')}
              style={rosterTab === 'away' ? { backgroundColor: getTeamColors('away').primary } : undefined}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-black cursor-pointer ${
                rosterTab === 'away' ? 'text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {activeGame.awayTeam.shortName}
            </button>
          </div>
        </div>

        <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[10px] font-black uppercase text-slate-400">
              {tracker.period} Team Fouls
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="font-mono text-2xl font-black text-white">{periodFouls}</span>
              {bonus && (
                <span
                  className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-lg ${
                    bonus.level === 'double'
                      ? 'bg-rose-600 text-white'
                      : 'bg-amber-500 text-slate-950'
                  }`}
                >
                  {bonus.label}
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <button
              onClick={() => addBenchTechnicalFoul(rosterTab)}
              className="px-2 py-1 rounded bg-rose-950/80 hover:bg-rose-800 text-rose-300 border border-rose-500/40 text-[10px] font-black cursor-pointer"
            >
              +TECH
            </button>
            <button
              onClick={() => addOtTimeout(rosterTab)}
              className="px-2 py-1 rounded bg-emerald-950/80 hover:bg-emerald-800 text-emerald-300 border border-emerald-500/40 text-[10px] font-black cursor-pointer"
            >
              +1 OT TO
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-1">
          <div>
            <div className="text-[9px] font-black uppercase text-slate-400 mb-1">Full TOs</div>
            <div className="flex gap-1.5">
              {fullUsed.map((used, idx) => (
                <button
                  key={idx}
                  onClick={() => toggleTimeoutPip(rosterTab, 'full', idx)}
                  className={`w-6 h-6 rounded-full border-2 font-black text-[10px] cursor-pointer ${
                    used
                      ? 'bg-slate-800 border-slate-700 text-slate-600 line-through'
                      : 'bg-emerald-500 border-emerald-300 text-slate-950'
                  }`}
                >
                  F
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-[9px] font-black uppercase text-slate-400 mb-1">30s TOs</div>
            <div className="flex gap-1.5">
              {thirtyUsed.map((used, idx) => (
                <button
                  key={idx}
                  onClick={() => toggleTimeoutPip(rosterTab, 'thirty', idx)}
                  className={`w-6 h-6 rounded-full border-2 font-black text-[10px] cursor-pointer ${
                    used
                      ? 'bg-slate-800 border-slate-700 text-slate-600 line-through'
                      : 'bg-amber-400 border-amber-200 text-slate-950'
                  }`}
                >
                  30
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
          {currentTeam.roster.map((player) => (
            <div
              key={player.id}
              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono font-black text-slate-300 w-7">#{player.num}</span>
                <span className="font-bold text-slate-100 truncate">{player.name}</span>
              </div>
              <span className="font-mono font-black text-slate-300">{player.fouls}F</span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  // =====================================================================
  // LAUNCHPAD / LANDING SCREEN (GAME + 7 CONNECT-AS ROLES)
  // =====================================================================
  if (showLaunchpad) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 flex items-center justify-center">
        <div className="max-w-4xl w-full space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-[#CC4E00] text-white font-black text-lg flex items-center justify-center shadow-xl">
                GB
              </div>
              <div>
                <h1 className="text-xl md:text-2xl font-black text-white tracking-tight">
                  Gameday Run of Show
                </h1>
                <p className="text-xs text-slate-400">
                  Real-time synchronized control room • Select game & connect role
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                  cloudStatus === 'synced'
                    ? 'bg-emerald-950/70 text-emerald-300 border-emerald-500/40'
                    : cloudStatus === 'error'
                    ? 'bg-rose-950/70 text-rose-300 border-rose-500/40'
                    : 'bg-slate-900 text-amber-300 border-amber-500/30'
                }`}
                title={cloudError || (cloudSchemaMode === 'v2' ? 'Firestore v2: venues → sports → games → cues (no shows_index)' : cloudSchemaMode === 'migrating' ? 'Migrating flat games to venues → sports → games → cues...' : 'Legacy flat games fallback')}
              >
                {cloudStatus === 'error' ? <CloudOff className="w-3.5 h-3.5" /> : <Cloud className="w-3.5 h-3.5" />}
                {!isOnline
                  ? 'Offline (Using Cache)'
                  : cloudSchemaMode === 'migrating'
                  ? 'Migrating Hierarchy...'
                  : cloudStatus === 'synced'
                  ? cloudSchemaMode === 'v2'
                    ? 'Cloud Synced · v2'
                    : 'Cloud Synced'
                  : cloudStatus === 'error'
                  ? `Offline${cloudError ? `: ${cloudError}` : ''}`
                  : 'Connecting...'}
              </span>
              <button
                onClick={() => setIsNewGameModalOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> New Game
              </button>
            </div>
          </div>

          {/* Step 1: Select Game */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-black uppercase tracking-widest text-slate-400">
                1. Select Game
              </div>
              {games.some((g) => g.archived) && (
                <button
                  type="button"
                  onClick={() => setShowArchivedGames((prev) => !prev)}
                  className="text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 cursor-pointer"
                >
                  {showArchivedGames
                    ? 'Hide Archived'
                    : `Show Archived (${games.filter((g) => g.archived).length})`}
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {games
                .filter((g) => showArchivedGames || !g.archived)
                .map((g) => (
                  <div
                    key={g.id}
                    onClick={() => setActiveGameId(g.id)}
                    className={`text-left p-4 rounded-2xl border transition cursor-pointer flex flex-col justify-between gap-3 ${
                      g.archived
                        ? 'bg-slate-900/50 border-slate-800 opacity-75 hover:opacity-100'
                        : activeGameId === g.id
                        ? 'bg-[#043371] border-[#CC4E00] ring-2 ring-[#CC4E00]/40 shadow-xl'
                        : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[10px] font-black uppercase tracking-wider text-orange-300 truncate">
                          {g.venue} • {g.sport}
                        </div>
                        {g.archived && (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 shrink-0">
                            Archived
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-black text-white mt-1">{g.title}</div>
                      <div className="text-[11px] text-blue-200 mt-1.5">
                        Tip {g.tipTime} • {g.format === 'quarters' ? 'Quarters' : 'Halves'} • {g.cues?.length || 0} cues
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-white/10">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          duplicateGame(g);
                        }}
                        className="px-2 py-1 rounded-lg bg-slate-950/70 hover:bg-slate-900 text-sky-300 border border-white/10 text-[10px] font-bold cursor-pointer"
                        title="Clone cues, rosters, and colors into a fresh game"
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleArchiveGame(g.id);
                        }}
                        className="px-2 py-1 rounded-lg bg-slate-950/70 hover:bg-slate-900 text-slate-300 hover:text-amber-300 border border-white/10 text-[10px] font-bold cursor-pointer"
                        title={g.archived ? 'Restore game to active list' : 'Archive game (keeps data safely saved)'}
                      >
                        {g.archived ? 'Restore' : 'Archive'}
                      </button>
                    </div>
                  </div>
                ))}
            </div>
            {sameVenueOtherGames.length > 0 && (
              <div className="bg-slate-900/90 border border-amber-500/35 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-amber-200 font-bold flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    Doubleheader at <strong className="text-white">{activeGame.venue}</strong>: jump to{' '}
                    <strong className="text-white">{sameVenueOtherGames[0].shortTitle}</strong> (keeps role, resets fouls/TOs/timers)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => switchToGame2(sameVenueOtherGames[0].id)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#CC4E00] hover:bg-[#e05800] text-white text-[11px] font-black cursor-pointer"
                  >
                    Switch to Game 2
                  </button>
                  <button
                    onClick={() => switchToGame2(sameVenueOtherGames[0].id, getOffsetTipTimeFromNow(25))}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-amber-400/40 text-amber-300 text-[11px] font-bold cursor-pointer"
                    title="Switch to Game 2 and set rolling tipoff 25 minutes from now"
                  >
                    Game 2 (+25m from now)
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Step 2: Connect As Role */}
          <div className="space-y-2.5">
            <div className="text-[11px] font-black uppercase tracking-widest text-slate-400">
              2. Connect As
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {ROLES.map((role) => {
                const Icon = role.icon;
                return (
                  <button
                    key={role.id}
                    onClick={() => {
                      setActiveRole(role.id);
                      setShowLaunchpad(false);
                    }}
                    className="p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-[#CC4E00] text-left transition flex flex-col gap-2 cursor-pointer group"
                  >
                    <div className="w-9 h-9 rounded-xl bg-slate-950 group-hover:bg-[#CC4E00] text-orange-400 group-hover:text-white flex items-center justify-center transition">
                      <Icon className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-sm font-black text-white">{role.short}</div>
                      <div className="text-[11px] text-slate-400 leading-snug mt-0.5">{role.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* New Game Wizard Modal */}
        {isNewGameModalOpen && (
          <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="text-base font-black text-white">New Game Setup</h3>
                <button
                  onClick={() => setIsNewGameModalOpen(false)}
                  className="p-1.5 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Venue</label>
                  <input
                    value={newGameForm.venue}
                    onChange={(e) => setNewGameForm({ ...newGameForm, venue: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Tip Time</label>
                  <input
                    value={newGameForm.tipTime}
                    onChange={(e) => setNewGameForm({ ...newGameForm, tipTime: e.target.value })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Opponent Name</label>
                  <input
                    value={newGameForm.awayName}
                    onChange={(e) => setNewGameForm({ ...newGameForm, awayName: e.target.value })}
                    placeholder="e.g. Dickinson Red Devils"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Opponent Abbr</label>
                  <input
                    value={newGameForm.awayShort}
                    onChange={(e) => setNewGameForm({ ...newGameForm, awayShort: e.target.value })}
                    placeholder="e.g. DCK"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white uppercase"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-bold text-slate-400 mb-1">Game Format</label>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setNewGameForm({ ...newGameForm, format: 'halves' })}
                      className={`flex-1 py-2 rounded-xl font-bold cursor-pointer ${
                        newGameForm.format === 'halves' ? 'bg-[#043371] text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'
                      }`}
                    >
                      Men&apos;s (Halves • 7/10 Bonus)
                    </button>
                    <button
                      onClick={() => setNewGameForm({ ...newGameForm, format: 'quarters' })}
                      className={`flex-1 py-2 rounded-xl font-bold cursor-pointer ${
                        newGameForm.format === 'quarters' ? 'bg-[#043371] text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'
                      }`}
                    >
                      Women&apos;s (Quarters • 5 Bonus)
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  onClick={() => setIsNewGameModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleCreateNewGame}
                  disabled={!newGameForm.awayName.trim()}
                  className="px-4 py-2 rounded-xl bg-[#CC4E00] disabled:opacity-40 text-xs font-black text-white cursor-pointer"
                >
                  Create &amp; Open Game
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-[#CC4E00] selection:text-white">
      {/* POP-UP CONTROL ROOM ALERT BANNER / MODAL FOR TARGETED ROLE */}
      {shouldShowAlertOnCurrentRole && (
        <div className="fixed inset-x-0 top-16 z-50 px-4 flex justify-center animate-bounce">
          <div className="max-w-3xl w-full bg-gradient-to-r from-[#CC4E00] via-amber-600 to-[#CC4E00] text-white rounded-2xl p-4 shadow-2xl border-2 border-white flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-slate-950/30 flex items-center justify-center shrink-0">
                <BellRing className="w-5 h-5 text-white" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-amber-100">
                  <span>Control Room Alert</span>
                  <span>•</span>
                  <span>{activeAlert.sentAt}</span>
                </div>
                <p className="text-sm md:text-base font-black text-white leading-snug">
                  {activeAlert.text}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {['Copy', 'Hold 30s', 'Need Sub #'].map((reply) => (
                <button
                  key={reply}
                  onClick={() => acknowledgeAlert(reply)}
                  className="px-2.5 py-2 rounded-xl bg-white/95 hover:bg-white text-slate-950 text-[11px] font-black shadow cursor-pointer"
                >
                  {reply}
                </button>
              ))}
              <button
                onClick={() => acknowledgeAlert('')}
                className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-900 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-lg cursor-pointer"
              >
                <Check className="w-4 h-4" /> Ack
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOP COLLEGIATE CONTROL ROOM HEADER (SLIM LIVE TIMING FIRST) */}
      <header className="bg-[#043371] border-b-2 border-[#CC4E00] px-4 py-2.5 shadow-2xl sticky top-0 z-30">
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-4">
          {/* Compact Game & Role Indicator */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#CC4E00] text-white font-black text-sm flex items-center justify-center shadow-lg ring-1 ring-white/20 shrink-0">
              GB
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={activeGame.id}
                  onChange={(e) => setActiveGameId(e.target.value)}
                  className="bg-slate-950/60 hover:bg-slate-950 text-white font-bold text-xs px-2 py-0.5 rounded-lg border border-white/15 focus:outline-none focus:border-[#CC4E00] cursor-pointer max-w-[200px] truncate"
                  title="Loaded Game"
                >
                  {games.map((g) => (
                    <option key={g.id} value={g.id} className="bg-slate-900 text-white">
                      {g.shortTitle} ({g.venue})
                    </option>
                  ))}
                </select>
                <select
                  value={activeRole}
                  onChange={(e) => setActiveRole(e.target.value)}
                  className="bg-white/10 hover:bg-white/20 text-orange-300 font-black text-[11px] uppercase tracking-wider px-2 py-0.5 rounded-lg border border-orange-400/30 focus:outline-none cursor-pointer"
                  title="Active Role View"
                >
                  {ROLES.map((role) => (
                    <option key={role.id} value={role.id} className="bg-slate-900 text-white">
                      {role.short}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-[10px] font-semibold text-blue-200 truncate flex items-center gap-1">
                  <span>{activeGame.venue} • {activeGame.sport} •</span>
                  <button
                    onClick={openTipTimeModal}
                    className="underline decoration-dotted decoration-amber-300/70 hover:text-amber-300 font-bold cursor-pointer"
                    title="Edit rolling tipoff time or switch to Game 2"
                  >
                    Tip {activeGame.tipTime}
                  </button>
                </span>
                <span
                  className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border ${
                    !isOnline
                      ? 'bg-rose-950/90 text-rose-300 border-rose-500/50'
                      : cloudStatus === 'synced'
                      ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40'
                      : 'bg-amber-950/80 text-amber-300 border-amber-500/40'
                  }`}
                  title={!isOnline ? 'Viewing offline localStorage cache' : 'Cloud sync status'}
                >
                  {!isOnline ? '● Offline (Cached)' : cloudStatus === 'synced' ? '● Live Sync' : '● Syncing'}
                </span>
                <button
                  onClick={() => {
                    setPrintRole(activeRole);
                    setPrintIncludeRosters(activeRole === 'producer' || activeRole === 'pa');
                    setPrintIncludeLineups(activeRole === 'producer' || activeRole === 'pa');
                    setIsPrintModalOpen(true);
                  }}
                  className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-950/70 hover:bg-slate-950 text-emerald-300 border border-white/10 cursor-pointer"
                  title="Open printable role-filtered cue sheet & roster backup packet"
                >
                  Print
                </button>
                <button
                  onClick={() => setShowLaunchpad(true)}
                  className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-950/70 hover:bg-slate-950 text-slate-300 border border-white/10 flex items-center gap-1 cursor-pointer"
                  title="Switch Game or Role"
                >
                  <LogOut className="w-2.5 h-2.5" /> Switch
                </button>
                <button
                  onClick={() => setIsAlertLogOpen(true)}
                  className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-950/70 hover:bg-slate-950 text-sky-300 border border-white/10 flex items-center gap-1 cursor-pointer"
                  title="Open Alert History & Message Log"
                >
                  <BellRing className="w-2.5 h-2.5" /> Log ({alertLog.length})
                </button>
                {activeAlert && (
                  <button
                    onClick={() => setIsAlertLogOpen(true)}
                    className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border cursor-pointer ${
                      activeAlert.acknowledged
                        ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40'
                        : 'bg-amber-500 text-slate-950 border-white animate-pulse'
                    }`}
                    title="View alert details & reply history"
                  >
                    {activeAlert.acknowledged
                      ? `✓ ${activeAlert.target.toUpperCase()}${activeAlert.replyText ? `: ${activeAlert.replyText}` : ' Ack'}`
                      : `● Alert ${activeAlert.target.toUpperCase()}`}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* CENTER STAGE: LARGE LOCAL CLOCK + LARGE COUNTDOWN CLOCK */}
          <div className="flex flex-wrap items-center gap-3 md:gap-5">
            {/* Large Local Clock */}
            <div className="bg-slate-950/80 border border-white/10 rounded-xl px-4 py-1.5 flex flex-col items-center justify-center min-w-[140px]">
              <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                Local Time
              </span>
              <span className="font-mono text-2xl md:text-3xl font-black text-amber-300 tracking-tight leading-none mt-0.5">
                {clockStr || '--:--:--'}
              </span>
            </div>

            {/* Large Synchronized Countdown Clock */}
            <div
              className={`border rounded-xl px-3.5 py-1.5 flex items-center gap-3 transition ${
                displayedCountdownSeconds === 0 && countdownMode === 'manual'
                  ? 'bg-rose-950/90 border-rose-400 animate-pulse'
                  : countdownMode === 'pregame'
                  ? 'bg-indigo-950/90 border-indigo-400 ring-1 ring-indigo-400/50'
                  : countdownRunning
                  ? 'bg-slate-950 border-[#CC4E00] ring-1 ring-[#CC4E00]/50'
                  : 'bg-slate-950/80 border-white/15'
              }`}
            >
              <div className="flex flex-col items-center min-w-[116px]">
                <span
                  className={`text-[9px] font-black uppercase tracking-widest truncate max-w-[130px] ${
                    countdownMode === 'pregame' ? 'text-indigo-300' : 'text-orange-300'
                  }`}
                  title={displayedCountdownLabel}
                >
                  {displayedCountdownLabel}
                </span>
                <span
                  className={`font-mono text-2xl md:text-3xl font-black tracking-tight leading-none mt-0.5 ${
                    displayedCountdownSeconds === 0 && countdownMode === 'manual'
                      ? 'text-rose-300'
                      : displayedCountdownSeconds <= 15 && (countdownRunning || countdownMode === 'pregame')
                      ? 'text-amber-400'
                      : 'text-white'
                  }`}
                >
                  {formatCountdown(displayedCountdownSeconds)}
                </span>
              </div>

              {/* Presets, Pregame Auto Mode & Controls */}
              {canControlClock ? (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-1">
                    {[
                      { secs: 30, label: ':30' },
                      { secs: 60, label: ':60' },
                      { secs: 75, label: ':75' },
                      { secs: 900, label: '15m' }
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        onClick={() => startCountdownPreset(preset.secs, preset.label)}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-black transition cursor-pointer ${
                          countdownMode === 'manual' && countdownPresetLabel === preset.label
                            ? 'bg-[#CC4E00] text-white'
                            : 'bg-slate-800 hover:bg-[#CC4E00] text-slate-200 hover:text-white'
                        }`}
                        title={`Load & immediately start ${preset.label}`}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <button
                      onClick={() => {
                        setCountdownRunning(false);
                        setCountdownMode((m) => (m === 'pregame' ? 'manual' : 'pregame'));
                      }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-black transition cursor-pointer ${
                        countdownMode === 'pregame'
                          ? 'bg-indigo-500 text-white'
                          : 'bg-slate-800 hover:bg-indigo-600 text-indigo-300 hover:text-white'
                      }`}
                      title="Pregame Wall-Clock Mode: auto-countdown to next pregame cue"
                    >
                      AUTO
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        if (countdownMode === 'pregame') {
                          setCountdownMode('manual');
                          setCountdownSeconds(pregameCountdownSeconds);
                          setCountdownPresetSeconds(pregameCountdownSeconds);
                          setCountdownRunning(true);
                        } else {
                          setCountdownRunning((r) => !r);
                        }
                      }}
                      className={`flex-1 px-2 py-0.5 rounded text-[10px] font-black uppercase transition cursor-pointer ${
                        countdownMode === 'pregame'
                          ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                          : countdownRunning
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      }`}
                    >
                      {countdownMode === 'pregame' ? 'Hold' : countdownRunning ? 'Pause' : 'Start'}
                    </button>
                    <button
                      onClick={resetCountdownToPreset}
                      className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-slate-300 cursor-pointer"
                      title={`Reset back to ${countdownPresetLabel} (paused)`}
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                    {activeRole === 'producer' && (
                      <button
                        onClick={() => setAllowPaClockControl((v) => !v)}
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase border transition cursor-pointer ${
                          allowPaClockControl
                            ? 'bg-emerald-950 text-emerald-300 border-emerald-500/50'
                            : 'bg-slate-900 text-slate-400 border-slate-700'
                        }`}
                        title="Toggle whether PA Tablet can also control the countdown clock"
                      >
                        {allowPaClockControl ? 'PA: ON' : 'PA: LOCK'}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-800 text-[9px] font-black uppercase tracking-wider text-slate-400">
                  <span>Synced</span>
                  <span className="text-slate-500">Producer Lock</span>
                </div>
              )}
            </div>
          </div>

          {/* Minimal Role-Specific Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {activeRole === 'producer' && (
              <>
                <button
                  onClick={() => setIsSendNoteOpen(true)}
                  className="bg-amber-500 hover:bg-amber-400 text-slate-950 px-2.5 py-2 rounded-xl text-xs font-black shadow flex items-center gap-1.5 transition cursor-pointer"
                  title="Send Pop-Up Note to PA / Dept"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">NOTE TO PA</span>
                </button>

                <button
                  onClick={() => setIsLibraryOpen(true)}
                  className="bg-slate-950/80 hover:bg-slate-900 text-white border border-white/20 px-2.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                  title="Open Reusable Read Library"
                >
                  <BookOpen className="w-3.5 h-3.5 text-orange-400" />
                  <span className="hidden xl:inline">Library</span>
                </button>

                <button
                  onClick={undoLastCue}
                  disabled={!latestCueUndo}
                  className="bg-slate-950/80 hover:bg-slate-900 disabled:opacity-35 text-amber-300 border border-amber-400/30 px-2.5 py-2 rounded-xl text-xs font-black flex items-center gap-1 transition cursor-pointer disabled:cursor-not-allowed"
                  title={latestCueUndo ? `Undo last cue change: ${latestCueUndo.label}` : 'No cue changes to undo'}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">Undo Cue</span>
                </button>

                <button
                  onClick={advanceNextCue}
                  className="bg-[#CC4E00] hover:bg-[#e05800] text-white px-3 py-2 rounded-xl text-xs font-black tracking-wide shadow-lg flex items-center gap-1 transition cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                  <span>NEXT CUE</span>
                </button>
              </>
            )}

            {activeRole === 'pa' && (
              <button
                onClick={() => {
                  setNoteTarget('producer');
                  setIsSendNoteOpen(true);
                }}
                className="bg-slate-950/80 hover:bg-slate-900 text-amber-300 border border-amber-400/30 px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                title="Send a quick note to the Producer booth"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Note to Producer</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* ACTIVE LIVE CUE STATUS BAR (Shown across all roles) */}
      {liveCue && (
        <div className="bg-gradient-to-r from-[#CC4E00]/30 via-slate-900 to-[#043371]/40 border-b border-[#CC4E00]/50 px-4 py-2">
          <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#CC4E00] text-white font-black uppercase tracking-wider text-[10px] animate-pulse">
                ● LIVE CUE
              </span>
              <span className="font-mono font-bold text-orange-300 bg-slate-950/80 px-2 py-0.5 rounded border border-orange-500/30">
                {liveCue.trigger}
              </span>
              <span className="font-extrabold text-white text-sm">{liveCue.title}</span>
            </div>
            {activeRole === 'producer' && (
              <button
                onClick={() => setCueStatus(liveCue.id, 'done')}
                className="px-2.5 py-1 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-300 border border-emerald-500/40 font-bold transition cursor-pointer"
              >
                Mark Done ✓
              </button>
            )}
          </div>
        </div>
      )}

      {/* LIVE DEAD-BALL SUBSTITUTION HANDOFF BANNER FOR VIDEO BOARD, MUSIC & PRODUCER/STATS */}
      {(activeRole === 'board' || activeRole === 'producer') && subQueue.length > 0 && (
        <div className="bg-sky-950/90 border-b border-sky-400/50 px-4 py-2.5">
          <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-500 text-slate-950 font-black uppercase tracking-wider text-[10px] animate-pulse">
                <ArrowLeftRight className="w-3 h-3" /> PENDING DEAD-BALL SUB ({subQueue.length})
              </span>
              {subQueue.map((sub) => (
                <div
                  key={sub.id}
                  className="bg-slate-950/90 border border-sky-400/40 rounded-lg px-2.5 py-1 text-xs flex flex-wrap items-center gap-2"
                >
                  <span className="font-black text-sky-300">{sub.teamShort}:</span>
                  <span className="font-extrabold text-emerald-300">
                    IN #{sub.playerIn.num} {sub.playerIn.name}
                  </span>
                  {sub.playerOut && (
                    <span className="text-slate-400 font-semibold">
                      (for #{sub.playerOut.num} {sub.playerOut.name})
                    </span>
                  )}
                  <div className="flex items-center gap-1 text-[10px] font-black">
                    {sub.notifyVideo && (
                      <span className="px-1.5 py-0.2 bg-sky-500/20 text-sky-300 rounded">
                        BOARD GFX
                      </span>
                    )}
                    {sub.notifyMusic && (
                      <span className="px-1.5 py-0.2 bg-emerald-500/20 text-emerald-300 rounded">
                        AUDIO STING
                      </span>
                    )}
                    {sub.notifyStats && (
                      <span className="px-1.5 py-0.2 bg-amber-500/20 text-amber-300 rounded">
                        STATS
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <span className="text-[11px] font-semibold text-sky-200">
              Auto-clears when PA reads at dead ball
            </span>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* ROLE VIEW 1: PA ANNOUNCER TABLET (2-TAB DECLUTTERED LAYOUT)           */}
      {/* ===================================================================== */}
      {activeRole === 'pa' && (
        <main className="max-w-[1600px] mx-auto p-4 space-y-4">
          {/* PERSISTENT TOP BAR: ACTIVE QUEUED SUBSTITUTIONS (SHOWS ON BOTH TABS) */}
          {subQueue.length > 0 && (
            <div className="bg-slate-900 border-2 border-amber-500 rounded-2xl p-3.5 shadow-2xl space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-amber-400" />
                  <h2 className="text-xs md:text-sm font-black uppercase tracking-wider text-white">
                    Pending Dead-Ball Substitutions ({subQueue.length})
                  </h2>
                </div>
                {announcedSubsLog.length > 0 && (
                  <button
                    onClick={() => setShowSubsLog(!showSubsLog)}
                    className="text-[11px] font-bold text-slate-300 hover:text-white bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800 cursor-pointer"
                  >
                    {showSubsLog ? 'Hide Log' : `Announced (${announcedSubsLog.length})`}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {subQueue.map((sub) => (
                  <div
                    key={sub.id}
                    className="bg-slate-950 border border-amber-500/40 rounded-xl p-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-amber-500 text-slate-950">
                          {sub.teamShort}
                        </span>
                        <span className="text-sm font-black text-white">
                          IN: #{sub.playerIn.num} {sub.playerIn.name}
                        </span>
                        {sub.playerIn.pronunciation && (
                          <span className="font-mono text-xs text-amber-300">
                            [{sub.playerIn.pronunciation}]
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {sub.playerOut
                          ? `For #${sub.playerOut.num} ${sub.playerOut.name}`
                          : 'Checked in at scorer’s table'}
                      </div>
                    </div>
                    <button
                      onClick={() => clearReadSubstitution(sub.id)}
                      className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase shrink-0 flex items-center gap-1.5 cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" /> Read & Clear
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TWO-TAB SWITCHER FOR PA VIEW */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 border border-slate-800 rounded-2xl p-2">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPaViewTab('reads')}
                className={`px-4 py-2.5 rounded-xl text-xs md:text-sm font-black transition flex items-center gap-2 cursor-pointer ${
                  paViewTab === 'reads'
                    ? 'bg-[#CC4E00] text-white shadow-lg'
                    : 'bg-slate-950 text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Mic className="w-4 h-4" />
                <span>Reads & Script</span>
              </button>
              <button
                onClick={() => setPaViewTab('rosters')}
                className={`px-4 py-2.5 rounded-xl text-xs md:text-sm font-black transition flex items-center gap-2 cursor-pointer ${
                  paViewTab === 'rosters'
                    ? 'bg-[#043371] text-white shadow-lg ring-1 ring-blue-400/50'
                    : 'bg-slate-950 text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>Rosters & Timeouts</span>
              </button>
            </div>

            {paViewTab === 'rosters' && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={openColorsModal}
                  className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-sky-300 border border-sky-500/30 text-xs font-black flex items-center gap-1.5 cursor-pointer"
                  title="Customize Home & Visitor team colors"
                >
                  <Palette className="w-3.5 h-3.5" />
                  <span>Colors</span>
                </button>
                <button
                  onClick={openTimeoutRulesModal}
                  className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-emerald-300 border border-emerald-500/30 text-xs font-black flex items-center gap-1.5 cursor-pointer"
                  title="Configure Full / 30s timeout counts and media presets"
                >
                  <Timer className="w-3.5 h-3.5" />
                  <span>TO Rules</span>
                </button>
                <button
                  onClick={advancePeriodAndResetFouls}
                  className="px-3 py-2 rounded-xl bg-[#043371] hover:bg-blue-700 text-white border border-blue-400/30 text-xs font-black flex items-center gap-1.5 cursor-pointer"
                  title="Advance Period & apply Men's/Women's foul reset rule"
                >
                  <Timer className="w-3.5 h-3.5" />
                  <span>Period: {tracker.period} → Next</span>
                </button>
                <button
                  onClick={() => setPaSidesFlipped((prev) => !prev)}
                  className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 border border-amber-500/30 text-xs font-black flex items-center gap-1.5 cursor-pointer"
                  title="Swap Home & Visitor left/right to match court or bench sides"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span>
                    Swap Sides ({paSidesFlipped ? `${activeGame.awayTeam.shortName} | ${activeGame.homeTeam.shortName}` : `${activeGame.homeTeam.shortName} | ${activeGame.awayTeam.shortName}`})
                  </span>
                </button>
                <button
                  onClick={undoLastFoul}
                  disabled={!latestFoulUndo}
                  className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-35 text-rose-300 border border-rose-500/35 text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                  title={latestFoulUndo ? `Undo last foul: ${latestFoulUndo.label}` : 'No fouls to undo'}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{latestFoulUndo ? `Undo (${latestFoulUndo.label})` : 'Undo Foul'}</span>
                </button>
                <button
                  onClick={() => updateTracker({ homePeriodFouls: 0, awayPeriodFouls: 0 })}
                  className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset Team Fouls
                </button>
              </div>
            )}
          </div>

          {/* PA TAB 1: ALL READS & SCRIPT (FULL WIDTH, CLEAN TELEPROMPTER FEEL) */}
          {paViewTab === 'reads' && (
            <div className="space-y-4">
              {/* Active PA Script Hero Card */}
              <div className="bg-slate-900 border-2 border-[#CC4E00] rounded-2xl p-5 shadow-2xl">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-[#CC4E00] text-white text-xs font-black uppercase tracking-wider">
                      LIVE PA READ
                    </span>
                    <span className="font-mono text-xs font-bold text-amber-300 bg-slate-950 px-2.5 py-1 rounded-lg border border-amber-500/30">
                      {liveCue ? liveCue.trigger : 'Standby'}
                    </span>
                    {liveCue?.broadcastRead && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase px-2.5 py-1 rounded-full bg-purple-600/30 text-purple-200 border border-purple-400/40">
                        <Radio className="w-3.5 h-3.5" /> ON BROADCAST STREAM
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {latestCueUndo && (
                      <button
                        onClick={undoLastCue}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-amber-300 border border-amber-500/40 text-xs font-black flex items-center gap-1 cursor-pointer"
                        title={`Undo: ${latestCueUndo.label}`}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Undo Cue</span>
                      </button>
                    )}
                    {liveCue && (
                      <button
                        onClick={advanceNextCue}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black cursor-pointer"
                      >
                        Done → Next Read
                      </button>
                    )}
                  </div>
                </div>

                {liveCue ? (
                  <div className="mt-4">
                    <h2 className="text-base font-extrabold text-orange-300 mb-2">
                      {liveCue.title}
                    </h2>
                    <p className="text-xl md:text-3xl leading-relaxed font-semibold text-white bg-slate-950/90 p-6 rounded-2xl border border-slate-800 whitespace-pre-line">
                      {liveCue.paScript || 'No spoken PA script for this cue.'}
                    </p>
                  </div>
                ) : (
                  <div className="py-8 text-center text-slate-400 font-semibold">
                    No cue is currently marked LIVE. Tap any cue below to bring it up.
                  </div>
                )}
              </div>

              {/* On Deck Preview Card */}
              {nextQueuedCue && (
                <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                        ON DECK
                      </span>
                      <span className="font-mono text-xs font-bold text-amber-300">
                        {nextQueuedCue.trigger}
                      </span>
                      <span className="font-bold text-sm text-white">
                        {nextQueuedCue.title}
                      </span>
                    </div>
                    <button
                      onClick={() => setCueStatus(nextQueuedCue.id, 'live')}
                      className="px-2.5 py-1 rounded-lg bg-[#043371] hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Load Now
                    </button>
                  </div>
                  <p className="text-sm text-slate-300 line-clamp-2">
                    {nextQueuedCue.paScript || '(Tech-only cue)'}
                  </p>
                </div>
              )}

              {/* Auto-Built Starting Lineups Intro Read */}
              <div className="bg-slate-900 border border-blue-500/40 rounded-2xl p-4 shadow-xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
                  <div>
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-amber-400" />
                      <h2 className="text-sm font-black uppercase tracking-wider text-white">
                        Auto-Built Starting Lineups Read
                      </h2>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Built from selected <span className="text-amber-400 font-bold">★ Starters</span> ({generatedLineupData.awayLines.length}/5 {activeGame.awayTeam.shortName} • {generatedLineupData.homeLines.length}/5 {activeGame.homeTeam.shortName})
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={openStaffModal}
                      className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 text-amber-300 border border-amber-500/30 text-[11px] font-bold cursor-pointer"
                    >
                      Coaches &amp; Officials
                    </button>
                    <select
                      value={lineupSortMode}
                      onChange={(e) => setLineupSortMode(e.target.value)}
                      className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-700 text-[11px] font-bold cursor-pointer"
                      title="Starting lineup intro order"
                    >
                      <option value="position">Order: G → F → C</option>
                      <option value="number">Order: Jersey #</option>
                      <option value="click">Order: Click (★1–5)</option>
                    </select>
                    <select
                      value={lineupCadence}
                      onChange={(e) => setLineupCadence(e.target.value)}
                      className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 text-sky-300 border border-slate-700 text-[11px] font-bold cursor-pointer"
                      title="Spoken PA cadence style"
                    >
                      <option value="standard">Style: Standard</option>
                      <option value="arena">Style: Arena Intro</option>
                      <option value="compact">Style: Compact</option>
                    </select>
                    <button
                      onClick={pushGeneratedLineupToCue}
                      className="px-3 py-1 rounded-lg bg-[#043371] hover:bg-blue-700 text-white text-[11px] font-black shadow cursor-pointer"
                    >
                      {lineupSyncBanner ? '✓ Pushed Lineup Cues!' : 'Push Individual Lineup Cues'}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-300">
                  {[
                    { label: 'Class', checked: lineupShowClass, set: setLineupShowClass },
                    { label: 'Hometown', checked: lineupShowHometown, set: setLineupShowHometown },
                    { label: 'Pronunciation', checked: lineupShowPronunciation, set: setLineupShowPronunciation },
                    { label: 'Coaches', checked: lineupShowCoaches, set: setLineupShowCoaches },
                    { label: 'Officials', checked: lineupShowOfficials, set: setLineupShowOfficials }
                  ].map((opt) => (
                    <label key={opt.label} className="inline-flex items-center gap-1.5 font-bold cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={opt.checked}
                        onChange={(e) => opt.set(e.target.checked)}
                        className="accent-amber-500"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                  {lineupShowCoaches && (
                    <div className="flex flex-wrap items-center gap-2 ml-auto pl-2 border-l border-slate-700/80">
                      <select
                        value={coachIntroOrder}
                        onChange={(e) => setCoachIntroOrder(e.target.value)}
                        className="px-2 py-0.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-amber-300 border border-slate-700 text-[11px] font-bold cursor-pointer"
                        title="Order of Head Coach and Assistant Coaches"
                      >
                        <option value="hc-first">Coaches: HC → Asst</option>
                        <option value="asst-first">Coaches: Asst → HC</option>
                        <option value="hc-only">Coaches: HC Only</option>
                      </select>
                      <select
                        value={coachIntroStyle}
                        onChange={(e) => setCoachIntroStyle(e.target.value)}
                        className="px-2 py-0.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-sky-300 border border-slate-700 text-[11px] font-bold cursor-pointer"
                        title="Spoken coach intro style"
                      >
                        <option value="standard">Coach Style: Standard</option>
                        <option value="arena">Coach Style: Arena Intro</option>
                        <option value="compact">Coach Style: Compact</option>
                      </select>
                      <label className="inline-flex items-center gap-1 font-bold text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={coachShowSeason}
                          onChange={(e) => setCoachShowSeason(e.target.checked)}
                          className="accent-amber-500"
                        />
                        <span>Season</span>
                      </label>
                    </div>
                  )}
                </div>

                <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm leading-relaxed text-slate-100">
                  <div>
                    <div
                      className="text-[11px] font-black uppercase tracking-wider mb-1.5"
                      style={{ color: getTeamColors('away').accent }}
                    >
                      Visitor: {activeGame.awayTeam.name}
                    </div>
                    {generatedLineupData.awayLines.length > 0 ? (
                      <ul className="space-y-1.5">
                        {generatedLineupData.awayLines.map((line, i) => (
                          <li
                            key={i}
                            className="pl-3 border-l-2"
                            style={{ borderLeftColor: getTeamColors('away').primary }}
                          >
                            {line}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-slate-500 italic">Select starters on the Rosters & Timeouts tab.</p>
                    )}
                    {generatedLineupData.awayCoachLine && (
                      <p className="text-xs text-amber-200/90 mt-2 italic">{generatedLineupData.awayCoachLine}</p>
                    )}
                  </div>
                  <div>
                    <div
                      className="text-[11px] font-black uppercase tracking-wider mb-1.5"
                      style={{ color: getTeamColors('home').accent }}
                    >
                      Home: {activeGame.homeTeam.name}
                    </div>
                    {generatedLineupData.homeLines.length > 0 ? (
                      <ul className="space-y-1.5 font-semibold text-white">
                        {generatedLineupData.homeLines.map((line, i) => (
                          <li
                            key={i}
                            className="pl-3 border-l-2"
                            style={{ borderLeftColor: getTeamColors('home').accent }}
                          >
                            {line}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-slate-500 italic">Select starters on the Rosters & Timeouts tab.</p>
                    )}
                    {generatedLineupData.homeCoachLine && (
                      <p className="text-xs text-amber-200/90 mt-2 italic">{generatedLineupData.homeCoachLine}</p>
                    )}
                  </div>
                  {generatedLineupData.officialsLine && (
                    <div className="md:col-span-2 pt-2 border-t border-slate-800 text-xs text-sky-200 font-medium">
                      {generatedLineupData.officialsLine}
                    </div>
                  )}
                </div>
              </div>

              {/* Full PA Script Sheet */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-slate-400">
                    Full PA Script Sheet
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {PHASES.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => setActivePhase(p.id)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                          activePhase === p.id
                            ? 'bg-[#043371] text-white'
                            : 'bg-slate-950 text-slate-400 hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {phaseCues
                    .filter((c) => c.paScript?.trim())
                    .map((cue) => (
                      <div
                        key={cue.id}
                        onClick={() => setCueStatus(cue.id, 'live')}
                        className={`p-3 rounded-xl border transition cursor-pointer ${
                          cue.status === 'live'
                            ? 'bg-[#CC4E00]/15 border-[#CC4E00]'
                            : cue.status === 'done'
                            ? 'bg-slate-950/40 border-slate-800/60 opacity-55'
                            : 'bg-slate-950/80 border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[11px] font-bold text-amber-300 shrink-0">
                              {resolveCueTriggerDisplay(cue, activeGame.tipTime)}
                            </span>
                            <span className="font-bold text-xs text-white truncate">
                              {cue.title}
                            </span>
                          </div>
                          <span className="text-[10px] font-black uppercase text-slate-400 shrink-0">
                            {cue.status}
                          </span>
                        </div>
                        <p className="text-sm text-slate-200 leading-snug whitespace-pre-line">
                          {cue.paScript}
                        </p>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}

          {/* PA TAB 2: SIDE-BY-SIDE ROSTERS + TIMEOUT TRACKERS (FLIPPABLE SIDES) */}
          {paViewTab === 'rosters' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
              {(paSidesFlipped ? ['away', 'home'] : ['home', 'away']).map((side) => {
                const isHome = side === 'home';
                const team = isHome ? activeGame.homeTeam : activeGame.awayTeam;
                const periodFouls = isHome ? tracker.homePeriodFouls : tracker.awayPeriodFouls;
                const bonus = isHome ? homeBonus : awayBonus;
                const fullUsed = isHome ? tracker.homeFullUsed : tracker.awayFullUsed;
                const thirtyUsed = isHome ? tracker.homeThirtyUsed : tracker.awayThirtyUsed;
                const startersCount = team.roster.filter((p) => p.starter).length;
                const teamColors = getTeamColors(side);

                return (
                  <section
                    key={side}
                    className="bg-slate-900 border rounded-2xl shadow-2xl overflow-hidden"
                    style={{ borderColor: `${teamColors.primary}99` }}
                  >
                    {/* Team Header + Timeout Tracker & Team Fouls */}
                    <div
                      className="px-4 py-3 border-b border-white/10 space-y-3"
                      style={{ backgroundColor: teamColors.primary }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-[10px] font-black uppercase tracking-widest text-white/80 flex items-center gap-1.5">
                            <span
                              className="w-2.5 h-2.5 rounded-full border border-white/50 inline-block"
                              style={{ backgroundColor: teamColors.accent }}
                            />
                            {isHome ? 'HOME TEAM' : 'VISITOR TEAM'}
                          </div>
                          <h2 className="text-base md:text-lg font-black text-white">
                            {team.name}
                          </h2>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={openColorsModal}
                            className="p-1.5 rounded-lg bg-black/25 hover:bg-black/40 text-white/90 border border-white/15 cursor-pointer"
                            title="Customize team colors"
                          >
                            <Palette className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => {
                              setImportSide(side);
                              setIsImportModalOpen(true);
                            }}
                            style={{ backgroundColor: teamColors.accent }}
                            className="px-2.5 py-1.5 rounded-lg hover:brightness-110 text-white text-[11px] font-black flex items-center gap-1 cursor-pointer shadow"
                          >
                            <Upload className="w-3 h-3" /> Import
                          </button>
                        </div>
                      </div>

                      {/* Timeout Tracker + Period Fouls Strip */}
                      <div className="bg-slate-950/75 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-3 border border-white/10">
                        <div className="flex items-center gap-3">
                          <div>
                            <div className="text-[9px] font-black uppercase text-slate-400">
                              Full TOs
                            </div>
                            <div className="flex gap-1.5 mt-1">
                              {fullUsed.map((used, idx) => (
                                <button
                                  key={idx}
                                  onClick={() => toggleTimeoutPip(side, 'full', idx)}
                                  className={`w-6 h-6 rounded-full border-2 font-black text-[10px] transition cursor-pointer ${
                                    used
                                      ? 'bg-slate-800 border-slate-700 text-slate-600 line-through'
                                      : 'bg-emerald-500 border-emerald-300 text-slate-950 shadow'
                                  }`}
                                  title={used ? 'Timeout Used (tap to restore)' : 'Full Timeout Available'}
                                >
                                  {tracker.fullLabel || 'F'}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <div className="text-[9px] font-black uppercase text-slate-400">
                              30s TOs
                            </div>
                            <div className="flex gap-1.5 mt-1">
                              {thirtyUsed.map((used, idx) => (
                                <button
                                  key={idx}
                                  onClick={() => toggleTimeoutPip(side, 'thirty', idx)}
                                  className={`w-6 h-6 rounded-full border-2 font-black text-[10px] transition cursor-pointer ${
                                    used
                                      ? 'bg-slate-800 border-slate-700 text-slate-600 line-through'
                                      : 'bg-amber-400 border-amber-200 text-slate-950 shadow'
                                  }`}
                                  title={used ? '30s Timeout Used (tap to restore)' : '30s Timeout Available'}
                                >
                                  {tracker.thirtyLabel || '30'}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {activeGame.sport === 'Basketball' && (
                          <div className="flex items-center gap-2">
                            <div className="text-right">
                              <div className="text-[9px] font-black uppercase text-slate-400">
                                {tracker.period} Fouls
                              </div>
                              <div className="font-mono text-xl font-black text-white leading-none">
                                {periodFouls}
                              </div>
                            </div>
                            {bonus && (
                              <span
                                className={`text-[10px] font-black uppercase px-2 py-1 rounded-lg ${
                                  bonus.level === 'double'
                                    ? 'bg-rose-600 text-white'
                                    : bonus.level === 'single'
                                    ? 'bg-amber-500 text-slate-950'
                                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                }`}
                              >
                                {bonus.label}
                              </span>
                            )}
                            <button
                              onClick={() => addBenchTechnicalFoul(side)}
                              className="px-1.5 py-1 rounded bg-rose-950/80 hover:bg-rose-800 text-rose-300 border border-rose-500/40 text-[9px] font-black cursor-pointer"
                              title="Add Bench / Technical Foul (counts toward team fouls)"
                            >
                              +TECH
                            </button>
                            <button
                              onClick={() => addOtTimeout(side)}
                              className="px-1.5 py-1 rounded bg-emerald-950/80 hover:bg-emerald-800 text-emerald-300 border border-emerald-500/40 text-[9px] font-black cursor-pointer"
                              title="Add +1 Overtime Full Timeout"
                            >
                              +1 OT
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Team Roster List */}
                    <div className="p-3 space-y-1.5">
                      <div className="flex items-center justify-between px-1 pb-1">
                        <span className="text-[11px] font-black uppercase text-slate-400">
                          Starters: <span className="text-amber-400">{startersCount}/5 ★</span>
                        </span>
                        {startersCount > 0 && (
                          <button
                            onClick={() => clearTeamStarters(side)}
                            className="text-[10px] font-bold text-slate-400 hover:text-rose-300 cursor-pointer"
                          >
                            Clear ★
                          </button>
                        )}
                      </div>

                      {team.roster.map((player) => {
                        const isFouledOut = player.fouls >= 5;
                        const isFoulTrouble = player.fouls === 4;
                        const isAlreadyQueuedIn = subQueue.some(
                          (s) => s.side === side && s.playerIn.id === player.id
                        );

                        return (
                          <div
                            key={player.id}
                            className={`flex items-center justify-between px-2.5 py-2 rounded-xl border transition ${
                              isFouledOut
                                ? 'bg-rose-950/40 border-rose-500/40 opacity-75'
                                : isFoulTrouble
                                ? 'bg-amber-950/30 border-amber-500/40'
                                : player.starter
                                ? 'bg-slate-950'
                                : 'bg-slate-950/70 border-slate-800/90'
                            }`}
                            style={
                              !isFouledOut && !isFoulTrouble && player.starter
                                ? { borderColor: `${teamColors.accent}88` }
                                : undefined
                            }
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <button
                                onClick={() => togglePlayerStarter(side, player.id)}
                                className={`leading-none cursor-pointer flex items-center gap-0.5 ${
                                  player.starter
                                    ? 'text-amber-400 text-base'
                                    : 'text-slate-700 hover:text-slate-400 text-base'
                                }`}
                                title={
                                  player.starter
                                    ? `Starter Selected${player.starterOrder ? ` (#${player.starterOrder} click order)` : ''}`
                                    : 'Set as Starter'
                                }
                              >
                                <span>★</span>
                                {player.starter && player.starterOrder && (
                                  <span className="font-mono text-[10px] font-black text-amber-300">
                                    {player.starterOrder}
                                  </span>
                                )}
                              </button>
                              <span className="font-mono text-xs font-black px-1.5 py-0.5 rounded bg-slate-800 text-white w-8 text-center shrink-0">
                                #{player.num}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-xs font-bold text-slate-100 truncate">
                                    {player.name}
                                  </span>
                                  <span className="text-[10px] text-slate-400 shrink-0">
                                    {player.pos}
                                  </span>
                                </div>
                                {player.pronunciation && (
                                  <div className="text-[10px] font-mono text-amber-300/90 truncate">
                                    [{player.pronunciation}]
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0 ml-2">
                              <button
                                onClick={() => queueSubstitution(side, player, null)}
                                disabled={isAlreadyQueuedIn}
                                className={`px-2 h-7 rounded text-[10px] font-black uppercase cursor-pointer ${
                                  isAlreadyQueuedIn
                                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                    : 'bg-slate-800 hover:bg-[#CC4E00] text-slate-200 hover:text-white'
                                }`}
                              >
                                {isAlreadyQueuedIn ? 'QUEUED' : '+ SUB'}
                              </button>

                              {activeGame.sport === 'Basketball' && (
                                <>
                                  <span
                                    className={`font-mono text-xs font-black w-5 text-center ${
                                      isFouledOut
                                        ? 'text-rose-400'
                                        : isFoulTrouble
                                        ? 'text-amber-400'
                                        : 'text-slate-300'
                                    }`}
                                  >
                                    {player.fouls}
                                  </span>
                                  <div className="flex items-center gap-0.5">
                                    <button
                                      onClick={() => adjustPlayerFoul(side, player.id, -1)}
                                      disabled={player.fouls === 0}
                                      className="w-6 h-7 rounded bg-slate-800 hover:bg-slate-700 text-xs font-bold disabled:opacity-30 cursor-pointer"
                                    >
                                      -
                                    </button>
                                    <button
                                      onClick={() => adjustPlayerFoul(side, player.id, 1)}
                                      disabled={player.fouls >= 5}
                                      style={{ backgroundColor: teamColors.primary }}
                                      className="px-2 h-7 rounded hover:brightness-125 text-white text-[10px] font-black disabled:opacity-30 cursor-pointer"
                                    >
                                      +F
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </main>
      )}

      {/* ===================================================================== */}
      {/* ROLE VIEW 2: PROMO TEAM (PHONE-FIRST MOBILE LAYOUT)                   */}
      {/* ===================================================================== */}
      {activeRole === 'promo' && (
        <main className="max-w-md mx-auto p-4 space-y-3">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="flex items-center gap-2 text-orange-400 text-xs font-black uppercase tracking-wider">
              <Smartphone className="w-4 h-4" /> On-Court Promo & Marketing Feed
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Tap <strong className="text-white">READY ON COURT</strong> once contestants/props are staged so Control Room sees green.
            </p>
          </div>

          {activeGame.cues.filter((c) => c.promoNotes?.trim()).length === 0 && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
              No promo crew cues assigned for this game yet.
            </div>
          )}
          {activeGame.cues
            .filter((c) => c.promoNotes?.trim())
            .map((cue) => (
              <div
                key={cue.id}
                className={`rounded-2xl border p-4 space-y-3 ${
                  cue.status === 'live'
                    ? 'bg-slate-900 border-[#CC4E00] ring-2 ring-[#CC4E00]/40'
                    : cue.status === 'done'
                    ? 'bg-slate-900/40 border-slate-800 opacity-60'
                    : 'bg-slate-900 border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-black px-2.5 py-1 rounded-lg bg-slate-950 text-amber-300 border border-amber-500/30">
                    {resolveCueTriggerDisplay(cue, activeGame.tipTime)}
                  </span>
                  <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-[#043371] text-blue-200">
                    {cue.phase}
                  </span>
                </div>

                <h3 className="text-base font-black text-white">{cue.title}</h3>

                <div className="bg-slate-950/90 border-l-4 border-orange-500 p-3 rounded-r-xl text-sm text-slate-100 font-medium leading-relaxed">
                  {cue.promoNotes}
                </div>

                <button
                  onClick={() => togglePromoReady(cue.id)}
                  className={`w-full py-3 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition cursor-pointer ${
                    cue.promoReady
                      ? 'bg-emerald-600 text-white shadow-lg'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {cue.promoReady ? 'READY ON COURT ✓' : 'TAP WHEN STAGED / READY'}
                </button>
              </div>
            ))}
        </main>
      )}

      {/* ===================================================================== */}
      {/* ROLE VIEW 3: BAND / PEP BAND (PLAY / HOLD & HARD CUT-OFFS)            */}
      {/* ===================================================================== */}
      {activeRole === 'band' && (
        <main className="max-w-3xl mx-auto p-4 space-y-3">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 text-amber-400 text-xs font-black uppercase tracking-wider">
                <Music className="w-4 h-4" /> Band & Pep Band Cue Sheet
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Synchronized with PA & House Audio so live band hits never collide with recorded tracks or reads.
              </p>
            </div>
          </div>
          {phaseCues.filter((c) => c.bandCue?.trim()).length === 0 && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
              No band cues assigned in this phase.
            </div>
          )}
          {phaseCues
            .filter((c) => c.bandCue?.trim())
            .map((cue) => {
            const isHold = cue.bandCue?.toUpperCase().startsWith('HOLD') || cue.bandCue?.toUpperCase().startsWith('TACET');
            return (
              <div
                key={cue.id}
                className={`rounded-2xl border p-4 ${
                  cue.status === 'live'
                    ? 'bg-slate-900 border-[#CC4E00] ring-2 ring-[#CC4E00]/40'
                    : 'bg-slate-900/90 border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded bg-slate-950 text-amber-300 border border-amber-500/30">
                      {resolveCueTriggerDisplay(cue, activeGame.tipTime)}
                    </span>
                    <span className="font-extrabold text-sm text-white">{cue.title}</span>
                  </div>
                  <span
                    className={`text-[11px] font-black px-2.5 py-0.5 rounded-full uppercase ${
                      isHold
                        ? 'bg-rose-600/25 text-rose-300 border border-rose-500/40'
                        : 'bg-emerald-600/25 text-emerald-300 border border-emerald-500/40'
                    }`}
                  >
                    {isHold ? 'HOLD / TACET' : 'BAND PLAY'}
                  </span>
                </div>

                <div className="bg-slate-950/90 rounded-xl p-3 border border-slate-800 text-sm font-bold text-slate-100">
                  {cue.bandCue}
                </div>
              </div>
            );
          })}
        </main>
      )}

      {/* ===================================================================== */}
      {/* ROLE VIEW: MUSIC / STATS & BROADCAST (STRICT BLANK-FIELD FILTERING)   */}
      {/* ===================================================================== */}
      {activeRole === 'musicstats' && (
        <main className="max-w-3xl mx-auto p-4 space-y-3">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="flex items-center gap-2 text-emerald-400 text-xs font-black uppercase tracking-wider">
              <BarChart3 className="w-4 h-4" /> Music / Audio &amp; Stats Cue Sheet
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Audio beds, stingers, and live dead-ball sub alerts (blank audio cues are hidden).
            </p>
          </div>
          {phaseCues.filter((c) => c.audio?.trim()).length === 0 && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
              No audio / music cues assigned in this phase.
            </div>
          )}
          {phaseCues
            .filter((c) => c.audio?.trim())
            .map((cue) => (
              <div
                key={cue.id}
                className={`rounded-2xl border p-4 ${
                  cue.status === 'live'
                    ? 'bg-slate-900 border-[#CC4E00] ring-2 ring-[#CC4E00]/40'
                    : 'bg-slate-900/90 border-slate-800'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-950 text-amber-300 border border-amber-500/30">
                    {resolveCueTriggerDisplay(cue, activeGame.tipTime)}
                  </span>
                  <span className="font-extrabold text-sm text-white">{cue.title}</span>
                </div>
                <div className="bg-emerald-950/30 border border-emerald-500/25 rounded-xl p-3 text-sm font-bold text-emerald-100">
                  {cue.audio}
                </div>
              </div>
            ))}
        </main>
      )}

      {activeRole === 'broadcast' && (
        <main className="max-w-3xl mx-auto p-4 space-y-3">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <div className="flex items-center gap-2 text-purple-400 text-xs font-black uppercase tracking-wider">
              <Radio className="w-4 h-4" /> Broadcast / Stream Cue Sheet
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Commercial breaks, simulcast mic opens, and lower-third triggers.
            </p>
          </div>
          {phaseCues.filter((c) => c.broadcast?.trim() || c.broadcastRead).length === 0 && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
              No broadcast / stream cues assigned in this phase.
            </div>
          )}
          {phaseCues
            .filter((c) => c.broadcast?.trim() || c.broadcastRead)
            .map((cue) => (
              <div
                key={cue.id}
                className={`rounded-2xl border p-4 space-y-2 ${
                  cue.status === 'live'
                    ? 'bg-slate-900 border-[#CC4E00] ring-2 ring-[#CC4E00]/40'
                    : 'bg-slate-900/90 border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-950 text-amber-300 border border-amber-500/30">
                      {resolveCueTriggerDisplay(cue, activeGame.tipTime)}
                    </span>
                    <span className="font-extrabold text-sm text-white">{cue.title}</span>
                  </div>
                  {cue.broadcastRead && (
                    <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-purple-600/30 text-purple-200 border border-purple-400/40">
                      Simulcast PA Read
                    </span>
                  )}
                </div>
                {cue.broadcast && (
                  <div className="bg-purple-950/30 border border-purple-500/25 rounded-xl p-3 text-sm font-bold text-purple-100">
                    {cue.broadcast}
                  </div>
                )}
              </div>
            ))}
        </main>
      )}

      {/* ===================================================================== */}
      {/* ROLE VIEW 4 & 5: PRODUCER MASTER & VIDEO BOARD / BROADCAST            */}
      {/* ===================================================================== */}
      {(activeRole === 'producer' || activeRole === 'board') && (
        <div className="max-w-[1600px] mx-auto p-4 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className={activeRole === 'producer' ? 'lg:col-span-8 space-y-4' : 'lg:col-span-12 space-y-4'}>
            {/* Phase Filter & Add Cue Toolbar */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3 shadow-lg">
              <div className="flex flex-wrap items-center gap-1.5">
                {PHASES.map((phase) => {
                  const roleScopedCues =
                    activeRole === 'board'
                      ? activeGame.cues.filter((c) => (c.boardRoutes || []).some((r) => r.slate?.trim()))
                      : activeGame.cues;
                  const count =
                    phase.id === 'all'
                      ? roleScopedCues.length
                      : roleScopedCues.filter((c) => c.phase === phase.id).length;
                  return (
                    <button
                      key={phase.id}
                      onClick={() => setActivePhase(phase.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                        activePhase === phase.id
                          ? 'bg-[#043371] text-white ring-1 ring-blue-400/50 shadow'
                          : 'bg-slate-950/70 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                      }`}
                    >
                      <span>{phase.label}</span>
                      <span className="text-[10px] px-1.5 rounded-full bg-slate-800 text-slate-300">
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={openZonesModal}
                  className="bg-slate-950/90 hover:bg-slate-800 text-sky-300 border border-sky-500/35 px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  title="Configure available Video / TV routing zones"
                >
                  <Tv className="w-3.5 h-3.5" />
                  <span>Zones ({boardZones.length})</span>
                </button>
                {activeRole === 'producer' && (
                  <>
                  <button
                    onClick={() => setIsLibraryOpen(true)}
                    className="bg-slate-800 hover:bg-slate-700 text-orange-300 px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>+ From Library</span>
                  </button>
                  <button
                    onClick={() => {
                      setIsNewCueModal(true);
                      setEditingCue({
                        phase: activePhase === 'all' ? 'ingame' : activePhase,
                        trigger: 'Media TO / Dead Ball',
                        title: '',
                        broadcastRead: false,
                        paScript: '',
                        boardRoutes: [{ id: `br-${Date.now()}`, slate: '', zone: boardZones[0] || 'Main Board' }],
                        audio: '',
                        lighting: '',
                        broadcast: '',
                        promoNotes: '',
                        bandCue: ''
                      });
                    }}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-xl text-xs font-bold shadow flex items-center gap-1 transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New Cue</span>
                  </button>
                  </>
                )}
              </div>
            </div>

            {/* Cues List */}
            <div className="space-y-3">
              {activeRole === 'board' &&
                phaseCues.filter((cue) => (cue.boardRoutes || []).some((r) => r.slate?.trim())).length === 0 && (
                  <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
                    No Video Board / TV routes assigned in this phase.
                  </div>
                )}
              {phaseCues
                .filter(
                  (cue) =>
                    activeRole !== 'board' ||
                    (cue.boardRoutes || []).some((r) => r.slate?.trim())
                )
                .map((cue, index) => {
                const isLive = cue.status === 'live';
                const isDone = cue.status === 'done';
                const isSkip = cue.status === 'skip';

                return (
                  <div
                    key={cue.id}
                    className={`rounded-2xl border transition-all duration-200 p-4 ${
                      isLive
                        ? 'bg-slate-900 border-[#CC4E00] ring-2 ring-[#CC4E00]/40 shadow-xl'
                        : isDone || isSkip
                        ? 'bg-slate-900/40 border-slate-800/80 opacity-65 hover:opacity-95'
                        : 'bg-slate-900/90 border-slate-800 hover:border-slate-700 shadow-md'
                    }`}
                  >
                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-800/80">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-[#043371] text-blue-200">
                          {cue.phase}
                        </span>
                        <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-lg bg-slate-950 text-amber-300 border border-amber-500/30">
                          {resolveCueTriggerDisplay(cue, activeGame.tipTime)}
                        </span>
                        {(() => {
                          const dur = getCueDurationInfo(cue);
                          if (!dur) return null;
                          const canChain = parseTipOffsetSeconds(cue.trigger) !== null;
                          return (
                            <span className="inline-flex items-center gap-1">
                              <span
                                className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded-lg border ${
                                  dur.exact
                                    ? 'bg-emerald-950/70 text-emerald-300 border-emerald-500/30'
                                    : 'bg-slate-900 text-slate-400 border-slate-700'
                                }`}
                                title={dur.exact ? 'Exact cue duration' : 'Estimated spoken PA read length (~140 wpm)'}
                              >
                                {dur.label}
                              </span>
                              {canChain && activeRole === 'producer' && (
                                <button
                                  onClick={() => chainNextCueOffset(cue.id)}
                                  className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-slate-800 hover:bg-emerald-700 text-slate-300 hover:text-white border border-slate-700 cursor-pointer"
                                  title="Set next cue's offset to this cue's start + duration"
                                >
                                  Chain →
                                </button>
                              )}
                            </span>
                          );
                        })()}
                        {cue.lineupGroup && (
                          <span
                            className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded border ${
                              cue.lineupGroup === 'home'
                                ? 'bg-blue-950/80 text-blue-300 border-blue-500/40'
                                : cue.lineupGroup === 'visitor'
                                ? 'bg-amber-950/80 text-amber-300 border-amber-500/40'
                                : 'bg-slate-800 text-slate-300 border-slate-600'
                            }`}
                          >
                            {cue.lineupGroup === 'officials' ? 'Officials' : `Lineup: ${cue.lineupGroup}`}
                          </span>
                        )}
                        <h3 className="font-extrabold text-sm md:text-base text-white">
                          {cue.title}
                        </h3>
                        {cue.broadcastRead && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-purple-600/25 text-purple-300 border border-purple-500/40">
                            <Radio className="w-3 h-3" /> Stream Simulcast
                          </span>
                        )}
                        {cue.promoNotes && (
                          <span
                            className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${
                              cue.promoReady
                                ? 'bg-emerald-600/25 text-emerald-300 border-emerald-500/40'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {cue.promoReady ? 'Promo Ready ✓' : 'Promo Staging'}
                          </span>
                        )}
                      </div>

                      {/* Controls */}
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setCueStatus(cue.id, 'live')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition flex items-center gap-1 cursor-pointer ${
                            isLive
                              ? 'bg-[#CC4E00] text-white shadow'
                              : 'bg-slate-800 hover:bg-[#CC4E00]/80 text-slate-300 hover:text-white'
                          }`}
                        >
                          <Play className="w-3 h-3 fill-current" /> LIVE
                        </button>
                        <button
                          onClick={() => setCueStatus(cue.id, isDone ? 'queued' : 'done')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer ${
                            isDone
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-800 hover:bg-emerald-600/30 text-slate-300'
                          }`}
                        >
                          <CheckCircle2 className="w-3 h-3" /> DONE
                        </button>
                        <button
                          onClick={() => setCueStatus(cue.id, isSkip ? 'queued' : 'skip')}
                          className={`px-2 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                            isSkip
                              ? 'bg-slate-600 text-white'
                              : 'bg-slate-800 hover:bg-slate-700 text-slate-400'
                          }`}
                        >
                          SKIP
                        </button>

                        {activeRole === 'producer' && (
                          <>
                            <div className="w-px h-5 bg-slate-800 mx-1" />
                            <button
                              onClick={() => saveCueToLibrary(cue)}
                              className="p-1 rounded bg-slate-800/80 hover:bg-orange-600 text-slate-300 hover:text-white cursor-pointer"
                              title="Save Cue to Reusable Read Library"
                            >
                              <BookOpen className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => moveCue(cue.id, -1)}
                              disabled={index === 0}
                              className="p-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-400 disabled:opacity-30 cursor-pointer"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => moveCue(cue.id, 1)}
                              disabled={index === phaseCues.length - 1}
                              className="p-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-400 disabled:opacity-30 cursor-pointer"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => {
                                setIsNewCueModal(false);
                                setEditingCue({
                                  ...cue,
                                  boardRoutes: cue.boardRoutes || []
                                });
                              }}
                              className="p-1 rounded bg-slate-800/80 hover:bg-blue-600 text-slate-300 hover:text-white cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => deleteCue(cue.id)}
                              className="p-1 rounded bg-slate-800/80 hover:bg-rose-600 text-slate-400 hover:text-white cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Structured Video Board Routing (Slate -> Zone) */}
                    {cue.boardRoutes && cue.boardRoutes.length > 0 && (
                      <div className="mt-3 bg-sky-950/30 border border-sky-500/30 rounded-xl p-3">
                        <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-sky-400 mb-2">
                          <Tv className="w-3.5 h-3.5" /> Video Board & Broadcast Routing (Slate → Zone)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {cue.boardRoutes.map((route) => (
                            <div
                              key={route.id}
                              className="bg-slate-950/90 border border-sky-500/20 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-bold text-sky-100 truncate">
                                {route.slate}
                              </span>
                              <span className="shrink-0 text-[10px] font-black uppercase px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-400/30">
                                → {route.zone}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* PA Script (Producer View) */}
                    {activeRole === 'producer' && cue.paScript && (
                      <div className="mt-2.5 bg-slate-950/80 border-l-4 border-[#CC4E00] rounded-r-xl px-3 py-2">
                        <div className="text-[10px] font-black uppercase tracking-wider text-orange-400">
                          PA Copy
                        </div>
                        <p className="text-xs md:text-sm text-slate-200 leading-snug mt-0.5">
                          “{cue.paScript}”
                        </p>
                      </div>
                    )}

                    {/* Audio, Lighting, Broadcast & Band Compact Chips */}
                    <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
                      {cue.audio && (
                        <div className="bg-emerald-950/30 border border-emerald-500/25 rounded-xl p-2">
                          <div className="flex items-center gap-1 text-[10px] font-black uppercase text-emerald-400">
                            <Volume2 className="w-3 h-3" /> Audio
                          </div>
                          <div className="text-xs font-semibold text-emerald-100 mt-0.5">
                            {cue.audio}
                          </div>
                        </div>
                      )}

                      {cue.lighting && (
                        <div className="bg-amber-950/30 border border-amber-500/25 rounded-xl p-2">
                          <div className="flex items-center gap-1 text-[10px] font-black uppercase text-amber-400">
                            <Lightbulb className="w-3 h-3" /> Lighting
                          </div>
                          <div className="text-xs font-semibold text-amber-100 mt-0.5">
                            {cue.lighting}
                          </div>
                        </div>
                      )}

                      {cue.broadcast && (
                        <div className="bg-purple-950/30 border border-purple-500/25 rounded-xl p-2">
                          <div className="flex items-center gap-1 text-[10px] font-black uppercase text-purple-400">
                            <Radio className="w-3 h-3" /> Broadcast
                          </div>
                          <div className="text-xs font-semibold text-purple-100 mt-0.5">
                            {cue.broadcast}
                          </div>
                        </div>
                      )}

                      {cue.bandCue && (
                        <div className="bg-indigo-950/30 border border-indigo-500/25 rounded-xl p-2">
                          <div className="flex items-center gap-1 text-[10px] font-black uppercase text-indigo-300">
                            <Music className="w-3 h-3" /> Band
                          </div>
                          <div className="text-xs font-semibold text-indigo-100 mt-0.5">
                            {cue.bandCue}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Producer View Right Sidecar */}
          {activeRole === 'producer' && (
            <aside className="lg:col-span-4 lg:sticky lg:top-28">
              {renderPaFoulTimeoutSidecar()}
            </aside>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 1: SEND NOTE TO PA / DEPARTMENT POP-UP COMMS                    */}
      {/* ===================================================================== */}
      {isSendNoteOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-amber-400" />
                <h3 className="text-base font-black text-white">
                  Send Pop-Up Note to Floor / Booth
                </h3>
              </div>
              <button
                onClick={() => setIsSendNoteOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1.5">
                Target Device / Role
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'producer', label: 'Producer' },
                  { id: 'pa', label: 'PA Tablet' },
                  { id: 'promo', label: 'Promo Mobile' },
                  { id: 'band', label: 'Band' },
                  { id: 'board', label: 'Video Board' },
                  { id: 'musicstats', label: 'Music/Stats' },
                  { id: 'broadcast', label: 'Broadcast' },
                  { id: 'all', label: 'All Devices' }
                ].map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setNoteTarget(t.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                      noteTarget === t.id
                        ? 'bg-[#CC4E00] text-white'
                        : 'bg-slate-950 text-slate-300 border border-slate-800'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] font-bold uppercase text-slate-400">
                  Quick Control Room Presets ({quickNotes.length})
                </label>
                <div className="flex items-center gap-2">
                  {isManagingQuickNotes && (
                    <button
                      type="button"
                      onClick={resetQuickNotes}
                      className="text-[10px] font-bold text-slate-400 hover:text-amber-300 cursor-pointer"
                    >
                      Reset Defaults
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsManagingQuickNotes((prev) => !prev)}
                    className="text-[10px] font-black uppercase text-sky-400 hover:text-sky-300 cursor-pointer"
                  >
                    {isManagingQuickNotes ? 'Done' : 'Manage'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {quickNotes.map((preset, idx) => (
                  <div
                    key={`${preset}-${idx}`}
                    className="inline-flex items-center bg-slate-950 border border-slate-800 rounded-lg overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setNoteText(preset)}
                      className="text-left text-[11px] hover:bg-slate-800 text-slate-200 px-2.5 py-1 cursor-pointer"
                    >
                      {preset}
                    </button>
                    {isManagingQuickNotes && (
                      <button
                        type="button"
                        onClick={() => removeQuickNote(idx)}
                        className="px-1.5 py-1 text-slate-500 hover:text-rose-300 hover:bg-rose-950/60 border-l border-slate-800 cursor-pointer"
                        title="Delete quick note"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ))}
                {quickNotes.length === 0 && (
                  <span className="text-[11px] text-slate-500 italic">
                    No saved quick notes yet.
                  </span>
                )}
              </div>

              {isManagingQuickNotes && (
                <div className="flex gap-1.5 mt-2">
                  <input
                    value={newQuickNoteInput}
                    onChange={(e) => setNewQuickNoteInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newQuickNoteInput.trim()) {
                        e.preventDefault();
                        addQuickNote(newQuickNoteInput);
                      }
                    }}
                    placeholder="Add reusable quick note..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={() => addQuickNote(newQuickNoteInput)}
                    disabled={!newQuickNoteInput.trim()}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-black cursor-pointer"
                  >
                    + Add
                  </button>
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-bold uppercase text-slate-400">
                  Message
                </label>
                {noteText.trim() && !quickNotes.includes(noteText.trim()) && (
                  <button
                    type="button"
                    onClick={() => addQuickNote(noteText)}
                    className="text-[10px] font-black text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Save as Quick Note
                  </button>
                )}
              </div>
              <textarea
                rows={2}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Type urgent note to pop up on target tablet..."
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setIsSendNoteOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => dispatchControlRoomNote()}
                disabled={!noteText.trim()}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 text-xs font-black shadow cursor-pointer"
              >
                Push Pop-Up Alert Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: REUSABLE READ & CUE LIBRARY DRAWER                           */}
      {/* ===================================================================== */}
      {isLibraryOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex justify-end">
          <div className="bg-slate-900 border-l border-slate-700 max-w-xl w-full h-full p-5 shadow-2xl flex flex-col justify-between overflow-y-auto">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <BookOpen className="w-5 h-5 text-orange-400" />
                  <div>
                    <h3 className="text-base font-black text-white">
                      Reusable Read & Cue Library
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Insert recurring sponsor reads, intros & promos into {activeGame.shortTitle}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={openNewLibraryItem}
                    className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> New
                  </button>
                  <button
                    onClick={() => setIsLibraryOpen(false)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Target Phase Selector + Search */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                    Insert Into Phase
                  </label>
                  <select
                    value={insertTargetPhase}
                    onChange={(e) => setInsertTargetPhase(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-white"
                  >
                    <option value="pregame">Pregame</option>
                    <option value="ingame">In-Game Cues</option>
                    <option value="halftime">Halftime</option>
                    <option value="postgame">Postgame</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                    Search Library
                  </label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={librarySearch}
                      onChange={(e) => setLibrarySearch(e.target.value)}
                      placeholder="Sponsor, anthem, 3rd down..."
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-8 pr-3 py-2 text-xs text-white"
                    />
                  </div>
                </div>
              </div>

              {/* Library Items */}
              <div className="space-y-2.5">
                {filteredLibrary.map((item) => (
                  <div
                    key={item.id}
                    className="bg-slate-950/90 border border-slate-800 rounded-xl p-3.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-[#043371] text-blue-200">
                            {item.sport}
                          </span>
                          <span className="text-[10px] font-bold text-orange-300">
                            {item.category}
                          </span>
                        </div>
                        <h4 className="font-extrabold text-sm text-white mt-1">
                          {item.title}
                        </h4>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => openEditLibraryItem(item)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer"
                          title="Edit library template"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => deleteLibraryItem(item.id)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-700 text-slate-400 hover:text-white cursor-pointer"
                          title="Delete library template"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => insertFromLibrary(item)}
                          className="px-3 py-1.5 rounded-xl bg-[#CC4E00] hover:bg-[#e05800] text-white text-xs font-black cursor-pointer"
                        >
                          + Insert
                        </button>
                      </div>
                    </div>

                    {item.paScript && (
                      <p className="text-xs text-slate-300 line-clamp-2 italic">
                        “{item.paScript}”
                      </p>
                    )}

                    {item.boardRoutes?.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.boardRoutes.map((r) => (
                          <span
                            key={r.id}
                            className="text-[10px] bg-sky-950/60 text-sky-300 border border-sky-500/30 px-2 py-0.5 rounded"
                          >
                            {r.slate} → {r.zone}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: ADD / EDIT CUE WITH STRUCTURED SLATE -> ZONE ROUTING         */}
      {/* ===================================================================== */}
      {editingCue && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-black text-white">
                {isNewCueModal ? 'Add New Gameday Cue' : 'Edit Gameday Cue'}
              </h3>
              <button
                onClick={() => {
                  setEditingCue(null);
                  setIsNewCueModal(false);
                }}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Game Phase
                </label>
                <select
                  value={editingCue.phase}
                  onChange={(e) => setEditingCue({ ...editingCue, phase: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-white"
                >
                  <option value="pregame">Pregame</option>
                  <option value="ingame">In-Game Cues</option>
                  <option value="halftime">Halftime</option>
                  <option value="postgame">Postgame</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Trigger / Anchor
                </label>
                <input
                  type="text"
                  value={editingCue.trigger}
                  onChange={(e) => setEditingCue({ ...editingCue, trigger: e.target.value })}
                  placeholder="e.g. -03:00 (auto from tip) or Media TO (Under 16:00)"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-amber-300"
                />
                {parseTipOffsetSeconds(editingCue.trigger) !== null && (
                  <p className="mt-1 text-[10px] font-mono text-emerald-400">
                    Auto from tip ({activeGame.tipTime}): {resolveCueTriggerDisplay(editingCue, activeGame.tipTime)}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Cue Title
                </label>
                <input
                  type="text"
                  value={editingCue.title}
                  onChange={(e) => setEditingCue({ ...editingCue, title: e.target.value })}
                  placeholder="e.g. First Media Timeout Sponsor Read"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-bold text-white"
                />
              </div>
              <div className="w-36">
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Duration (Opt.)
                </label>
                <input
                  type="text"
                  value={
                    editingCue.durationInput !== undefined
                      ? editingCue.durationInput
                      : editingCue.durationSec
                      ? formatDurationShort(editingCue.durationSec)
                      : ''
                  }
                  onChange={(e) =>
                    setEditingCue({ ...editingCue, durationInput: e.target.value })
                  }
                  placeholder="1:30 or 90s"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-emerald-300"
                />
                {(() => {
                  const rawIn = editingCue.durationInput;
                  const parsed = rawIn !== undefined ? parseDurationInput(rawIn) : editingCue.durationSec;
                  if (parsed) return null;
                  const est = getCueDurationInfo({ paScript: editingCue.paScript });
                  return est ? (
                    <p className="mt-0.5 text-[9px] font-mono text-slate-400">{est.label}</p>
                  ) : null;
                })()}
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-bold text-purple-300 pt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!editingCue.broadcastRead}
                  onChange={(e) =>
                    setEditingCue({ ...editingCue, broadcastRead: e.target.checked })
                  }
                  className="accent-purple-500"
                />
                <span>Stream Simulcast Read</span>
              </label>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-orange-400 mb-1">
                PA Announcer Script
              </label>
              <textarea
                rows={3}
                value={editingCue.paScript || ''}
                onChange={(e) => setEditingCue({ ...editingCue, paScript: e.target.value })}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>

            {/* Structured Slate -> Zone Routing */}
            <div className="bg-sky-950/25 border border-sky-500/30 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-black uppercase text-sky-400">
                  Video Board & Broadcast Routing (Slate → Zone)
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={openZonesModal}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-sky-300 border border-sky-500/40 text-[11px] font-bold cursor-pointer"
                  >
                    Edit Zones
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingCue({
                        ...editingCue,
                        boardRoutes: [
                          ...(editingCue.boardRoutes || []),
                          { id: `br-${Date.now()}`, slate: '', zone: boardZones[0] || 'Main Board' }
                        ]
                      })
                    }
                    className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold cursor-pointer"
                  >
                    + Add Route
                  </button>
                </div>
              </div>
              {(editingCue.boardRoutes || []).map((route, rIdx) => (
                <div key={route.id} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={route.slate}
                    onChange={(e) => {
                      const updated = [...editingCue.boardRoutes];
                      updated[rIdx] = { ...route, slate: e.target.value };
                      setEditingCue({ ...editingCue, boardRoutes: updated });
                    }}
                    placeholder="Slate / Asset name..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                  <select
                    value={route.zone}
                    onChange={(e) => {
                      const updated = [...editingCue.boardRoutes];
                      updated[rIdx] = { ...route, zone: e.target.value };
                      setEditingCue({ ...editingCue, boardRoutes: updated });
                    }}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-sky-300 font-bold"
                  >
                    {(boardZones.includes(route.zone) ? boardZones : [route.zone, ...boardZones].filter(Boolean)).map((z) => (
                      <option key={z} value={z}>
                        {z}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const updated = editingCue.boardRoutes.filter((_, i) => i !== rIdx);
                      setEditingCue({ ...editingCue, boardRoutes: updated });
                    }}
                    className="p-1.5 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase text-emerald-400 mb-1">
                  Audio / Music Cue
                </label>
                <input
                  type="text"
                  value={editingCue.audio || ''}
                  onChange={(e) => setEditingCue({ ...editingCue, audio: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-amber-400 mb-1">
                  Lighting Cue
                </label>
                <input
                  type="text"
                  value={editingCue.lighting || ''}
                  onChange={(e) => setEditingCue({ ...editingCue, lighting: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-purple-400 mb-1">
                  Broadcast / Stream Note
                </label>
                <input
                  type="text"
                  value={editingCue.broadcast || ''}
                  onChange={(e) => setEditingCue({ ...editingCue, broadcast: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-indigo-300 mb-1">
                  Band / Pep Band Cue
                </label>
                <input
                  type="text"
                  value={editingCue.bandCue || ''}
                  onChange={(e) => setEditingCue({ ...editingCue, bandCue: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-orange-300 mb-1">
                Promo Team Notes
              </label>
              <input
                type="text"
                value={editingCue.promoNotes || ''}
                onChange={(e) => setEditingCue({ ...editingCue, promoNotes: e.target.value })}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={() => {
                  setEditingCue(null);
                  setIsNewCueModal(false);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => saveCueModal(editingCue)}
                disabled={!editingCue.title?.trim()}
                className="px-4 py-2 rounded-xl bg-[#CC4E00] hover:bg-[#e05800] disabled:opacity-40 text-xs font-black text-white shadow cursor-pointer"
              >
                Save Cue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 4: FULL ROSTER PASTE IMPORT (##, NAME, POS, HT, CLASS, TOWN)    */}
      {/* ===================================================================== */}
      {isImportModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Upload className="w-4 h-4 text-orange-400" />
                  Paste Import Roster
                </h3>
                <p className="text-[11px] text-slate-400">
                  Paste tab-, pipe- (<code className="text-slate-300">|</code>), or comma-separated rows:{' '}
                  <code className="text-amber-300">## | Name | Pos | Cl | Ht | Hometown | Pronunciation</code>
                </p>
              </div>
              <button
                onClick={() => setIsImportModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
                <button
                  onClick={() => setImportSide('home')}
                  style={importSide === 'home' ? { backgroundColor: getTeamColors('home').primary } : undefined}
                  className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
                    importSide === 'home' ? 'text-white shadow' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: getTeamColors('home').accent }}
                  />
                  Home: {activeGame.homeTeam.shortName}
                </button>
                <button
                  onClick={() => setImportSide('away')}
                  style={importSide === 'away' ? { backgroundColor: getTeamColors('away').primary } : undefined}
                  className={`px-3 py-1.5 rounded-lg text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
                    importSide === 'away' ? 'text-white shadow' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: getTeamColors('away').accent }}
                  />
                  Visitor: {activeGame.awayTeam.shortName}
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() =>
                    setImportRawText(
                      importSide === 'home' ? SAMPLE_HOME_ROSTER_PASTE : SAMPLE_VISITOR_ROSTER_PASTE
                    )
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 text-[11px] font-bold cursor-pointer"
                >
                  Load Sample ({importSide === 'home' ? 'Home' : 'Visitor'})
                </button>
                {importRawText && (
                  <button
                    onClick={() => setImportRawText('')}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/60 text-slate-300 hover:text-rose-200 text-[11px] font-bold cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <textarea
              value={importRawText}
              onChange={(e) => setImportRawText(e.target.value)}
              rows={6}
              placeholder={`##	Name	Pos	Cl	Ht	Hometown	Pronunciation
2	Caleb Davis	G	Sr.	6-1	Baltimore, Md.	KAY-leb DAY-vis`}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-orange-500 resize-y"
            />

            {/* Live Parsed Preview */}
            <div className="flex-1 min-h-0 flex flex-col bg-slate-950/90 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-[11px]">
                <span className="font-black uppercase tracking-wider text-slate-400">
                  Live Parsed Preview
                </span>
                <span
                  className={`font-bold ${
                    parsedImportPreview.length > 0 ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                >
                  {parsedImportPreview.length}{' '}
                  {parsedImportPreview.length === 1 ? 'player' : 'players'} ready
                </span>
              </div>

              {parsedImportPreview.length > 0 ? (
                <div className="overflow-auto max-h-48">
                  <table className="w-full text-left text-[11px]">
                    <thead className="sticky top-0 bg-slate-900 text-slate-400 uppercase text-[10px]">
                      <tr>
                        <th className="px-2.5 py-1.5 font-black">#</th>
                        <th className="px-2.5 py-1.5 font-black">Name</th>
                        <th className="px-2.5 py-1.5 font-black">Pos</th>
                        <th className="px-2.5 py-1.5 font-black">Cl</th>
                        <th className="px-2.5 py-1.5 font-black">Ht</th>
                        <th className="px-2.5 py-1.5 font-black">Hometown</th>
                        <th className="px-2.5 py-1.5 font-black">Pronunciation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-slate-200">
                      {parsedImportPreview.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-900/60">
                          <td className="px-2.5 py-1.5 font-mono font-black text-white">#{p.num}</td>
                          <td className="px-2.5 py-1.5 font-bold">{p.name}</td>
                          <td className="px-2.5 py-1.5 text-slate-300">{p.pos}</td>
                          <td className="px-2.5 py-1.5 text-slate-300">{p.classYear}</td>
                          <td className="px-2.5 py-1.5 font-mono text-slate-300">{p.height}</td>
                          <td className="px-2.5 py-1.5 text-slate-400">{p.hometown}</td>
                          <td className="px-2.5 py-1.5 font-mono text-amber-300/90">{p.pronunciation}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-6 text-center text-xs text-slate-500">
                  Paste rows from Excel, Google Sheets, or SIDEARM above to preview before importing.
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <span className="text-[11px] text-amber-300/90">
                Replaces the current{' '}
                <strong>
                  {importSide === 'home' ? activeGame.homeTeam.name : activeGame.awayTeam.name}
                </strong>{' '}
                roster and syncs to cloud.
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setIsImportModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={applyImportedRoster}
                  disabled={parsedImportPreview.length === 0}
                  className="px-4 py-2 rounded-xl bg-[#CC4E00] hover:bg-[#e05800] disabled:opacity-40 text-xs font-black text-white shadow cursor-pointer flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Apply {parsedImportPreview.length > 0 ? `${parsedImportPreview.length} Players` : 'Roster'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 5: COACHES & OFFICIALS (AUTO-BUILT STARTING LINEUPS)            */}
      {/* ===================================================================== */}
      {isStaffModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-xl w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white">Coaches &amp; Officials</h3>
                <p className="text-[11px] text-slate-400">
                  Automatically appended to the Starting Lineups intro read and synced to cloud.
                </p>
              </div>
              <button
                onClick={() => setIsStaffModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-orange-300 mb-1">
                  Home Head Coach ({activeGame.homeTeam.shortName})
                </label>
                <div className="flex gap-2">
                  <input
                    value={staffDraft.homeHeadCoach}
                    onChange={(e) => setStaffDraft({ ...staffDraft, homeHeadCoach: e.target.value })}
                    placeholder="e.g. George Petrie"
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                  <input
                    value={staffDraft.homeHeadCoachSeason}
                    onChange={(e) => setStaffDraft({ ...staffDraft, homeHeadCoachSeason: e.target.value })}
                    placeholder="Season (e.g. 12th)"
                    className="w-28 bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-amber-300"
                    title="Auto-formats numbers/ordinals like 12 or 12th into '12th season'"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-400 mb-1">
                  Home Assistant(s)
                </label>
                <input
                  value={staffDraft.homeAssistants}
                  onChange={(e) => setStaffDraft({ ...staffDraft, homeAssistants: e.target.value })}
                  placeholder="e.g. John Smith and Jane Doe"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-300 mb-1">
                  Visitor Head Coach ({activeGame.awayTeam.shortName})
                </label>
                <div className="flex gap-2">
                  <input
                    value={staffDraft.awayHeadCoach}
                    onChange={(e) => setStaffDraft({ ...staffDraft, awayHeadCoach: e.target.value })}
                    placeholder="e.g. Glenn Robinson"
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                  <input
                    value={staffDraft.awayHeadCoachSeason}
                    onChange={(e) => setStaffDraft({ ...staffDraft, awayHeadCoachSeason: e.target.value })}
                    placeholder="Season (e.g. 8th)"
                    className="w-28 bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-amber-300"
                    title="Auto-formats numbers/ordinals like 8 or 8th into '8th season'"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-400 mb-1">
                  Visitor Assistant(s)
                </label>
                <input
                  value={staffDraft.awayAssistants}
                  onChange={(e) => setStaffDraft({ ...staffDraft, awayAssistants: e.target.value })}
                  placeholder="e.g. Alex Johnson"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div className="sm:col-span-2 pt-2 border-t border-slate-800">
                <div className="text-[10px] font-black uppercase tracking-wider text-sky-400 mb-2">
                  Game Officials
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    value={staffDraft.referee}
                    onChange={(e) => setStaffDraft({ ...staffDraft, referee: e.target.value })}
                    placeholder="Referee"
                    className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                  <input
                    value={staffDraft.umpire1}
                    onChange={(e) => setStaffDraft({ ...staffDraft, umpire1: e.target.value })}
                    placeholder="Umpire 1"
                    className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                  <input
                    value={staffDraft.umpire2}
                    onChange={(e) => setStaffDraft({ ...staffDraft, umpire2: e.target.value })}
                    placeholder="Umpire 2"
                    className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={() => setIsStaffModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={saveStaffModal}
                className="px-4 py-2 rounded-xl bg-[#CC4E00] hover:bg-[#e05800] text-xs font-black text-white shadow cursor-pointer"
              >
                Save to Lineup Read
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 6: CONFIGURABLE TIMEOUT RULES                                   */}
      {/* ===================================================================== */}
      {isTimeoutRulesOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white">Configurable Timeout Rules</h3>
                <p className="text-[11px] text-slate-400">
                  Pick a preset or customize Full &amp; 30s counts and pip labels.
                </p>
              </div>
              <button
                onClick={() => setIsTimeoutRulesOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10px] font-black uppercase text-slate-400">Quick Presets</div>
              <div className="flex flex-wrap gap-1.5">
                {TIMEOUT_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    onClick={() =>
                      setTimeoutRulesDraft({
                        ...timeoutRulesDraft,
                        presetName: preset.name,
                        fullCount: preset.fullCount,
                        thirtyCount: preset.thirtyCount,
                        fullLabel: preset.fullLabel,
                        thirtyLabel: preset.thirtyLabel
                      })
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                      timeoutRulesDraft.presetName === preset.name
                        ? 'bg-[#043371] text-white border-blue-400'
                        : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    {preset.name} ({preset.fullCount}/{preset.thirtyCount})
                  </button>
                ))}
              </div>
              {(() => {
                const activePreset = TIMEOUT_PRESETS.find((p) => p.name === timeoutRulesDraft.presetName);
                return activePreset?.note ? (
                  <div className="mt-2 p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-slate-300 leading-snug">
                    <span className="font-black text-emerald-400">Rule Note: </span>
                    {activePreset.note}
                  </div>
                ) : null;
              })()}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-emerald-300 mb-1">Full TO Count</label>
                <input
                  type="number"
                  min={0}
                  max={8}
                  value={timeoutRulesDraft.fullCount}
                  onChange={(e) => setTimeoutRulesDraft({ ...timeoutRulesDraft, presetName: 'Custom', fullCount: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold text-emerald-300 mb-1">Full Pip Label</label>
                <input
                  value={timeoutRulesDraft.fullLabel}
                  onChange={(e) => setTimeoutRulesDraft({ ...timeoutRulesDraft, fullLabel: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold text-amber-300 mb-1">30s TO Count</label>
                <input
                  type="number"
                  min={0}
                  max={8}
                  value={timeoutRulesDraft.thirtyCount}
                  onChange={(e) => setTimeoutRulesDraft({ ...timeoutRulesDraft, presetName: 'Custom', thirtyCount: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold text-amber-300 mb-1">30s Pip Label</label>
                <input
                  value={timeoutRulesDraft.thirtyLabel}
                  onChange={(e) => setTimeoutRulesDraft({ ...timeoutRulesDraft, thirtyLabel: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={timeoutRulesDraft.applyReset}
                onChange={(e) => setTimeoutRulesDraft({ ...timeoutRulesDraft, applyReset: e.target.checked })}
                className="accent-emerald-500"
              />
              <span>Reset all timeout pips to unused when applying</span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={resetAllTimeoutPips}
                className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-amber-500/40 text-amber-300 text-xs font-black flex items-center gap-1.5 cursor-pointer"
                title="Reset both teams' timeout pips to unused immediately"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset All Pips
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setIsTimeoutRulesOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={applyTimeoutRules}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-black text-white shadow cursor-pointer"
                >
                  Apply Timeout Rules
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 7: TEAM COLORS CUSTOMIZATION                                    */}
      {/* ===================================================================== */}
      {isColorsModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Palette className="w-4 h-4 text-sky-400" />
                  Customize Team Colors
                </h3>
                <p className="text-[11px] text-slate-400">
                  Sets header backgrounds, borders, Import buttons, and lineup accents across synced tablets.
                </p>
              </div>
              <button
                onClick={() => setIsColorsModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                {
                  key: 'home',
                  label: 'Home Team',
                  name: activeGame.homeTeam.name,
                  shortName: activeGame.homeTeam.shortName,
                  primaryField: 'homePrimary',
                  accentField: 'homeAccent'
                },
                {
                  key: 'away',
                  label: 'Visitor Team',
                  name: activeGame.awayTeam.name,
                  shortName: activeGame.awayTeam.shortName,
                  primaryField: 'awayPrimary',
                  accentField: 'awayAccent'
                }
              ].map((cfg) => (
                <div key={cfg.key} className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden">
                  {/* Live Header Preview */}
                  <div
                    className="px-3.5 py-2.5 flex items-center justify-between border-b border-white/10"
                    style={{ backgroundColor: colorsDraft[cfg.primaryField] }}
                  >
                    <div className="min-w-0">
                      <div className="text-[9px] font-black uppercase tracking-widest text-white/80 flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full border border-white/50"
                          style={{ backgroundColor: colorsDraft[cfg.accentField] }}
                        />
                        {cfg.label}
                      </div>
                      <div className="text-sm font-black text-white truncate">{cfg.name}</div>
                    </div>
                    <span
                      className="px-2 py-1 rounded text-[10px] font-black text-white shadow shrink-0"
                      style={{ backgroundColor: colorsDraft[cfg.accentField] }}
                    >
                      {cfg.shortName}
                    </span>
                  </div>

                  <div className="p-3.5 space-y-3 text-xs">
                    <div>
                      <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">
                        Primary Color (Header / Border)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={
                            /^#[0-9A-Fa-f]{6}$/.test(colorsDraft[cfg.primaryField])
                              ? colorsDraft[cfg.primaryField]
                              : '#043371'
                          }
                          onChange={(e) =>
                            setColorsDraft({ ...colorsDraft, [cfg.primaryField]: e.target.value })
                          }
                          className="w-10 h-8 rounded cursor-pointer bg-transparent border border-slate-700"
                        />
                        <input
                          value={colorsDraft[cfg.primaryField]}
                          onChange={(e) =>
                            setColorsDraft({ ...colorsDraft, [cfg.primaryField]: e.target.value })
                          }
                          placeholder="#043371"
                          className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 font-mono text-white"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">
                        Accent Color (Buttons / Lineups)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={
                            /^#[0-9A-Fa-f]{6}$/.test(colorsDraft[cfg.accentField])
                              ? colorsDraft[cfg.accentField]
                              : '#CC4E00'
                          }
                          onChange={(e) =>
                            setColorsDraft({ ...colorsDraft, [cfg.accentField]: e.target.value })
                          }
                          className="w-10 h-8 rounded cursor-pointer bg-transparent border border-slate-700"
                        />
                        <input
                          value={colorsDraft[cfg.accentField]}
                          onChange={(e) =>
                            setColorsDraft({ ...colorsDraft, [cfg.accentField]: e.target.value })
                          }
                          placeholder="#CC4E00"
                          className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 font-mono text-white"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="text-[10px] font-black uppercase text-slate-500 mb-1.5">
                        Quick Swatches (sets Primary)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {TEAM_COLOR_SWATCHES.map((sw) => (
                          <button
                            key={sw.hex}
                            onClick={() =>
                              setColorsDraft({ ...colorsDraft, [cfg.primaryField]: sw.hex })
                            }
                            style={{ backgroundColor: sw.hex }}
                            className={`w-5 h-5 rounded-full border transition cursor-pointer ${
                              colorsDraft[cfg.primaryField]?.toLowerCase() === sw.hex.toLowerCase()
                                ? 'border-white scale-110 ring-2 ring-white/40'
                                : 'border-white/25 hover:scale-110'
                            }`}
                            title={sw.label}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={() =>
                  setColorsDraft({
                    homePrimary: '#043371',
                    homeAccent: '#CC4E00',
                    awayPrimary: '#334155',
                    awayAccent: '#94A3B8'
                  })
                }
                className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                Reset Defaults
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setIsColorsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={saveTeamColors}
                  className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-black text-white shadow cursor-pointer"
                >
                  Save Team Colors
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 8: ROLLING TIPOFF TIME & DOUBLEHEADER SWITCH                    */}
      {/* ===================================================================== */}
      {isTipModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Timer className="w-4 h-4 text-amber-400" />
                  Rolling Tipoff Time &amp; Doubleheader
                </h3>
                <p className="text-[11px] text-slate-400">
                  Adjust tipoff on the fly to automatically recalculate Pregame AUTO countdown anchors.
                </p>
              </div>
              <button
                onClick={() => setIsTipModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-black uppercase text-[10px] text-slate-400 mb-1">
                  New Tipoff Time (Current: {activeGame.tipTime})
                </label>
                <div className="flex items-center gap-2">
                  <input
                    value={tipTimeDraft}
                    onChange={(e) => setTipTimeDraft(e.target.value)}
                    placeholder="e.g. 7:30 PM"
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono font-bold text-white"
                  />
                  {tipDeltaMinutes !== 0 && (
                    <span className="px-2.5 py-2 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-300 font-mono font-black">
                      {tipDeltaMinutes > 0 ? `+${tipDeltaMinutes}m` : `${tipDeltaMinutes}m`}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[-5, 5, 10, 15, 20, 30].map((offset) => (
                  <button
                    key={offset}
                    onClick={() => {
                      const base = parseClockTimeToMinutes(tipTimeDraft) ?? parseClockTimeToMinutes(activeGame.tipTime);
                      if (base !== null) setTipTimeDraft(formatMinutesToClockTime(base + offset));
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-mono font-bold text-[11px] cursor-pointer"
                  >
                    {offset > 0 ? `+${offset}m` : `${offset}m`}
                  </button>
                ))}
                <button
                  onClick={() => setTipTimeDraft(getOffsetTipTimeFromNow(20))}
                  className="px-2.5 py-1 rounded-lg bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-400/40 text-indigo-200 font-bold text-[11px] cursor-pointer"
                >
                  Now +20m
                </button>
                <button
                  onClick={() => setTipTimeDraft(getOffsetTipTimeFromNow(30))}
                  className="px-2.5 py-1 rounded-lg bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-400/40 text-indigo-200 font-bold text-[11px] cursor-pointer"
                >
                  Now +30m
                </button>
              </div>

              <label className="inline-flex items-center gap-2 font-bold text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shiftPregameCues}
                  onChange={(e) => setShiftPregameCues(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>
                  Shift all Pregame cue clock times by{' '}
                  {tipDeltaMinutes !== 0 ? `${tipDeltaMinutes > 0 ? '+' : ''}${tipDeltaMinutes} min` : '0 min'}
                </span>
              </label>

              {shiftPregameCues && tipDeltaMinutes !== 0 && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-1 max-h-36 overflow-auto">
                  <div className="text-[10px] font-black uppercase text-slate-500 mb-1">
                    Preview Shifted Pregame Anchors
                  </div>
                  {activeGame.cues
                    .filter((c) => c.phase === 'pregame')
                    .map((c) => (
                      <div key={c.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-300 truncate">{c.title}</span>
                        <span className="font-mono text-amber-300 shrink-0">
                          {resolveCueTriggerDisplay(c, tipTimeDraft)}
                        </span>
                      </div>
                    ))}
                </div>
              )}

              {sameVenueOtherGames.length > 0 && (
                <div className="pt-3 border-t border-slate-800 space-y-2">
                  <div className="text-[10px] font-black uppercase tracking-wider text-sky-400">
                    Doubleheader Quick Switch ({activeGame.venue})
                  </div>
                  {sameVenueOtherGames.map((other) => (
                    <div
                      key={other.id}
                      className="flex flex-wrap items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2"
                    >
                      <div>
                        <div className="font-bold text-white text-xs">{other.title}</div>
                        <div className="text-[10px] text-slate-400">
                          Tip {other.tipTime} • {other.format === 'quarters' ? 'Quarters' : 'Halves'}
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => switchToGame2(other.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#CC4E00] hover:bg-[#e05800] text-white text-[10px] font-black cursor-pointer"
                        >
                          Switch to Game 2
                        </button>
                        <button
                          onClick={() => switchToGame2(other.id, getOffsetTipTimeFromNow(25))}
                          className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 text-[10px] font-bold cursor-pointer"
                        >
                          +25m Now
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={() => setIsTipModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={saveRollingTipTime}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-black text-slate-950 shadow cursor-pointer"
              >
                Save Tip Time
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 9: ADD / EDIT REUSABLE LIBRARY TEMPLATE                         */}
      {/* ===================================================================== */}
      {editingLibItem && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <form
            onSubmit={saveLibraryItem}
            className="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white">
                  {isNewLibItem ? 'New Library Template' : 'Edit Library Template'}
                </h3>
                <p className="text-[11px] text-slate-400">
                  Saved templates sync across devices and can be inserted into any game phase.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingLibItem(null);
                  setIsNewLibItem(false);
                }}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-bold uppercase text-[10px] text-slate-400 mb-1">
                  Template Title *
                </label>
                <input
                  required
                  value={editingLibItem.title}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, title: e.target.value })}
                  placeholder="e.g. Adams County Ortho Sponsor Read"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold uppercase text-[10px] text-slate-400 mb-1">
                  Default Trigger
                </label>
                <input
                  value={editingLibItem.trigger || ''}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, trigger: e.target.value })}
                  placeholder="Media TO / Dead Ball"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold uppercase text-[10px] text-slate-400 mb-1">
                  Sport Scope
                </label>
                <select
                  value={editingLibItem.sport || 'All Sports'}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, sport: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                >
                  {LIBRARY_SPORTS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold uppercase text-[10px] text-slate-400 mb-1">
                  Category
                </label>
                <select
                  value={editingLibItem.category || 'Sponsor Read'}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, category: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                >
                  {LIBRARY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-end pb-1">
                <label className="inline-flex items-center gap-2 font-bold text-purple-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!editingLibItem.broadcastRead}
                    onChange={(e) =>
                      setEditingLibItem({ ...editingLibItem, broadcastRead: e.target.checked })
                    }
                    className="accent-purple-500"
                  />
                  <span>On Broadcast Stream</span>
                </label>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-orange-400 mb-1">
                Spoken PA Script
              </label>
              <textarea
                rows={3}
                value={editingLibItem.paScript || ''}
                onChange={(e) => setEditingLibItem({ ...editingLibItem, paScript: e.target.value })}
                placeholder="Write the exact read for the PA announcer..."
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>

            <div className="bg-sky-950/25 border border-sky-500/30 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-black uppercase text-sky-400">
                  Video Board &amp; Broadcast Routing (Slate → Zone)
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={openZonesModal}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-sky-300 border border-sky-500/40 text-[11px] font-bold cursor-pointer"
                  >
                    Edit Zones
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingLibItem({
                        ...editingLibItem,
                        boardRoutes: [
                          ...(editingLibItem.boardRoutes || []),
                          { id: `lr-${Date.now()}`, slate: '', zone: boardZones[0] || 'Main Board' }
                        ]
                      })
                    }
                    className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold cursor-pointer"
                  >
                    + Add Route
                  </button>
                </div>
              </div>
              {(editingLibItem.boardRoutes || []).map((route, rIdx) => (
                <div key={route.id} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={route.slate}
                    onChange={(e) => {
                      const updated = [...editingLibItem.boardRoutes];
                      updated[rIdx] = { ...route, slate: e.target.value };
                      setEditingLibItem({ ...editingLibItem, boardRoutes: updated });
                    }}
                    placeholder="Slate / Asset name..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                  />
                  <select
                    value={route.zone}
                    onChange={(e) => {
                      const updated = [...editingLibItem.boardRoutes];
                      updated[rIdx] = { ...route, zone: e.target.value };
                      setEditingLibItem({ ...editingLibItem, boardRoutes: updated });
                    }}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-sky-300 font-bold"
                  >
                    {(boardZones.includes(route.zone) ? boardZones : [route.zone, ...boardZones].filter(Boolean)).map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const updated = editingLibItem.boardRoutes.filter((_, i) => i !== rIdx);
                      setEditingLibItem({ ...editingLibItem, boardRoutes: updated });
                    }}
                    className="p-1.5 rounded bg-slate-800 hover:bg-rose-600 text-slate-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold uppercase text-[10px] text-emerald-400 mb-1">
                  Audio / Music Cue
                </label>
                <input
                  value={editingLibItem.audio || ''}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, audio: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold uppercase text-[10px] text-amber-400 mb-1">
                  Lighting Cue
                </label>
                <input
                  value={editingLibItem.lighting || ''}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, lighting: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold uppercase text-[10px] text-purple-400 mb-1">
                  Broadcast / Stream Note
                </label>
                <input
                  value={editingLibItem.broadcast || ''}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, broadcast: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block font-bold uppercase text-[10px] text-pink-400 mb-1">
                  Promo Crew Note
                </label>
                <input
                  value={editingLibItem.promoNotes || ''}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, promoNotes: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold uppercase text-[10px] text-cyan-400 mb-1">
                  Band / Pep Band Cue
                </label>
                <input
                  value={editingLibItem.bandCue || ''}
                  onChange={(e) => setEditingLibItem({ ...editingLibItem, bandCue: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setEditingLibItem(null);
                  setIsNewLibItem(false);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-black text-white shadow cursor-pointer"
              >
                {isNewLibItem ? 'Add to Library' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 10: CONFIGURE VIDEO / TV ROUTING ZONES                          */}
      {/* ===================================================================== */}
      {isZonesModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[70] flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Tv className="w-4 h-4 text-sky-400" />
                  Video / TV Routing Zones
                </h3>
                <p className="text-[11px] text-slate-400">
                  Add, rename, reorder, or remove Slate → Zone destinations across all cues &amp; templates.
                </p>
              </div>
              <button
                onClick={() => setIsZonesModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-2">
              <input
                value={newZoneInput}
                onChange={(e) => setNewZoneInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newZoneInput.trim()) {
                    e.preventDefault();
                    setZonesDraft([...zonesDraft, newZoneInput.trim()]);
                    setNewZoneInput('');
                  }
                }}
                placeholder="e.g. vMix Program, GoStream Pull-Away, Lobby TV..."
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              />
              <button
                onClick={() => {
                  if (!newZoneInput.trim()) return;
                  setZonesDraft([...zonesDraft, newZoneInput.trim()]);
                  setNewZoneInput('');
                }}
                className="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-black text-white cursor-pointer flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </div>

            <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
              {zonesDraft.map((z, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5"
                >
                  <input
                    value={z}
                    onChange={(e) => {
                      const next = [...zonesDraft];
                      next[idx] = e.target.value;
                      setZonesDraft(next);
                    }}
                    className="flex-1 bg-transparent text-xs font-bold text-white focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => {
                      const next = [...zonesDraft];
                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                      setZonesDraft(next);
                    }}
                    className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 cursor-pointer"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === zonesDraft.length - 1}
                    onClick={() => {
                      const next = [...zonesDraft];
                      [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                      setZonesDraft(next);
                    }}
                    className="p-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-30 text-slate-300 cursor-pointer"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={zonesDraft.length <= 1}
                    onClick={() => setZonesDraft(zonesDraft.filter((_, i) => i !== idx))}
                    className="p-1 rounded bg-slate-800 hover:bg-rose-700 disabled:opacity-30 text-slate-300 hover:text-white cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={() => setZonesDraft([...DEFAULT_BOARD_ZONES])}
                className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                Reset Defaults
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setIsZonesModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={saveZonesConfig}
                  className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-black text-white shadow cursor-pointer"
                >
                  Save Zones
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 11: ALERT HISTORY / MESSAGE LOG DRAWER                          */}
      {/* ===================================================================== */}
      {isAlertLogOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex justify-end">
          <div className="bg-slate-900 border-l border-slate-700 max-w-md w-full h-full p-5 shadow-2xl flex flex-col justify-between overflow-y-auto">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <BellRing className="w-5 h-5 text-amber-400" />
                  <div>
                    <h3 className="text-base font-black text-white">Alert History &amp; Log</h3>
                    <p className="text-[11px] text-slate-400">
                      Live comms &amp; quick replies for {activeGame.shortTitle}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {activeRole === 'producer' && (
                    <button
                      onClick={() => {
                        setIsAlertLogOpen(false);
                        setIsSendNoteOpen(true);
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black cursor-pointer"
                    >
                      + Alert
                    </button>
                  )}
                  <button
                    onClick={() => setIsAlertLogOpen(false)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {alertLog.length === 0 ? (
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-6 text-center text-xs text-slate-400">
                  No control-room alerts sent for this game yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {alertLog.map((entry) => (
                    <div
                      key={entry.id}
                      className={`rounded-xl p-3 border space-y-1.5 ${
                        entry.acknowledged
                          ? 'bg-slate-950/80 border-slate-800'
                          : 'bg-amber-950/35 border-amber-500/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <div className="flex items-center gap-1.5">
                          <span className="font-black uppercase px-1.5 py-0.5 rounded bg-[#043371] text-blue-200">
                            {(entry.fromRole || 'producer').toUpperCase()} → {(entry.target || 'all').toUpperCase()}
                          </span>
                          <span className="font-mono text-slate-400">{entry.sentAt}</span>
                        </div>
                        {entry.acknowledged ? (
                          <span className="font-black text-emerald-300 bg-emerald-950/80 border border-emerald-500/40 px-1.5 py-0.5 rounded">
                            ✓ {entry.replyText ? entry.replyText : 'Ack'}
                            {entry.ackBy ? ` (${entry.ackBy.toUpperCase()})` : ''}
                          </span>
                        ) : (
                          <span className="font-black text-amber-300 animate-pulse">
                            Pending
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-slate-100 leading-snug">
                        {entry.text}
                      </p>
                      {entry.ackAt && (
                        <div className="text-[10px] text-slate-500 font-mono">
                          Responded at {entry.ackAt}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {activeRole === 'producer' && alertLog.length > 0 && (
              <div className="pt-3 mt-4 border-t border-slate-800 flex justify-end">
                <button
                  onClick={clearAlertLog}
                  className="px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-rose-900/60 border border-slate-700 text-slate-300 hover:text-rose-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear Log
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 12: PRINTABLE ROLE-FILTERED CUE SHEET & ROSTER PACKET           */}
      {/* ===================================================================== */}
      {isPrintModalOpen && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-white">Printable Backup Packet</h3>
                <p className="text-[11px] text-slate-400">
                  Wi-Fi backup filtered strictly by role for {activeGame.shortTitle}.
                </p>
              </div>
              <button
                onClick={() => setIsPrintModalOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-black uppercase text-[10px] text-slate-400 mb-1">
                  Role Filter
                </label>
                <select
                  value={printRole}
                  onChange={(e) => setPrintRole(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-bold"
                >
                  {ROLES.map((r) => (
                    <option key={r.id} value={r.id}>{r.label}</option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 font-bold text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={printIncludeLineups}
                  onChange={(e) => setPrintIncludeLineups(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Include Auto-Built Starting Lineups Read</span>
              </label>

              <label className="flex items-center gap-2 font-bold text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={printIncludeRosters}
                  onChange={(e) => setPrintIncludeRosters(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Include Home &amp; Visitor Rosters + Pronunciations</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={downloadPrintPacketHtml}
                className="px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
              >
                Download .html
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setIsPrintModalOpen(false)}
                  className="px-3 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    openPrintPacketWindow();
                    setIsPrintModalOpen(false);
                  }}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-black text-white shadow cursor-pointer"
                >
                  Open Print View
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
