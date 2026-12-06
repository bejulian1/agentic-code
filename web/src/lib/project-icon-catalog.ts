/**
 * The «Velg prosjektikon» catalogue: curated Lucide icons (searchable by Norwegian and English keywords), the 18
 * colour swatches and the emoji grid. Lucide components are imported one by one so the bundle only carries these.
 */
import {
  Atom, Blocks, Book, BookOpen, Bot, Box, Braces, Brain, Briefcase, Bug, Calendar, Camera, ChartBar, ChartLine, Cloud, CloudCog,
  Code, Coffee, Compass, Cpu, Database, Feather, Film, FlaskConical, Flame, Folder, FolderCode, Gamepad2, Gem, Gift, GitBranch,
  Globe, GraduationCap, Hammer, Headphones, Heart, House, Image, Joystick, Key, Layers, LayoutDashboard, Leaf, Lightbulb, Lock,
  Mail, Map as MapIcon, Microscope, Monitor, Moon, Mountain, Music, Newspaper, Notebook, Orbit, Package, Palette, PenTool, Plane, Puzzle,
  Radio, Rocket, Satellite, Send, Server, Shield, ShieldCheck, ShoppingBag, Smartphone, Snowflake, Sparkles, Sprout, Star, Store,
  Sun, Target, Terminal, Trophy, Truck, Users, Video, Wallet, WandSparkles, Wifi, Workflow, Wrench, Zap, type LucideIcon,
} from "lucide-react";

export interface LucideChoice { id: string; label: string; icon: LucideIcon; keywords: string }

/** The first 24 match T3's default grid; the rest come up in search. */
export const LUCIDE_PROJECT_ICONS: readonly LucideChoice[] = [
  { id: "folder-code", label: "Mappe", icon: FolderCode, keywords: "folder mappe kode prosjekt" },
  { id: "code", label: "Kode", icon: Code, keywords: "code kode utvikling" },
  { id: "terminal", label: "Terminal", icon: Terminal, keywords: "terminal shell cli kommandolinje" },
  { id: "globe", label: "Nett", icon: Globe, keywords: "globe web nettside internett" },
  { id: "server", label: "Server", icon: Server, keywords: "server backend api" },
  { id: "database", label: "Database", icon: Database, keywords: "database sql data" },
  { id: "bot", label: "Bot", icon: Bot, keywords: "bot ai agent robot" },
  { id: "sparkles", label: "Gnister", icon: Sparkles, keywords: "sparkles ai magi gnister" },
  { id: "smartphone", label: "Mobil", icon: Smartphone, keywords: "smartphone mobil app ios android" },
  { id: "monitor", label: "Skjerm", icon: Monitor, keywords: "monitor desktop skjerm" },
  { id: "cloud-cog", label: "Sky", icon: CloudCog, keywords: "cloud sky drift infrastruktur" },
  { id: "box", label: "Boks", icon: Box, keywords: "box pakke modul boks" },
  { id: "book-open", label: "Bok", icon: BookOpen, keywords: "book bok dokumentasjon docs" },
  { id: "flask", label: "Kolbe", icon: FlaskConical, keywords: "flask lab eksperiment kolbe test" },
  { id: "shield", label: "Skjold", icon: Shield, keywords: "shield sikkerhet security skjold" },
  { id: "rocket", label: "Rakett", icon: Rocket, keywords: "rocket rakett lansering startup" },
  { id: "gamepad", label: "Spill", icon: Gamepad2, keywords: "gamepad spill game" },
  { id: "music", label: "Musikk", icon: Music, keywords: "music musikk lyd" },
  { id: "image", label: "Bilde", icon: Image, keywords: "image bilde foto grafikk" },
  { id: "shopping-bag", label: "Butikk", icon: ShoppingBag, keywords: "shopping butikk handel ecommerce" },
  { id: "git-branch", label: "Gren", icon: GitBranch, keywords: "git branch gren versjon" },
  { id: "workflow", label: "Arbeidsflyt", icon: Workflow, keywords: "workflow arbeidsflyt automasjon pipeline" },
  { id: "wrench", label: "Verktøy", icon: Wrench, keywords: "wrench verktøy tools" },
  { id: "layers", label: "Lag", icon: Layers, keywords: "layers lag stack" },
  { id: "folder", label: "Mappe (tom)", icon: Folder, keywords: "folder mappe" },
  { id: "cloud", label: "Sky (enkel)", icon: Cloud, keywords: "cloud sky" },
  { id: "book", label: "Bok (lukket)", icon: Book, keywords: "book bok" },
  { id: "shield-check", label: "Godkjent", icon: ShieldCheck, keywords: "shield check sikker godkjent" },
  { id: "atom", label: "Atom", icon: Atom, keywords: "atom react vitenskap" },
  { id: "blocks", label: "Blokker", icon: Blocks, keywords: "blocks blokker komponenter" },
  { id: "braces", label: "Klammer", icon: Braces, keywords: "braces json klammer" },
  { id: "brain", label: "Hjerne", icon: Brain, keywords: "brain hjerne ai ml" },
  { id: "briefcase", label: "Jobb", icon: Briefcase, keywords: "briefcase jobb arbeid business" },
  { id: "bug", label: "Feil", icon: Bug, keywords: "bug feil debug" },
  { id: "calendar", label: "Kalender", icon: Calendar, keywords: "calendar kalender plan" },
  { id: "camera", label: "Kamera", icon: Camera, keywords: "camera kamera foto" },
  { id: "chart-bar", label: "Diagram", icon: ChartBar, keywords: "chart diagram statistikk analyse" },
  { id: "chart-line", label: "Graf", icon: ChartLine, keywords: "chart graf trend" },
  { id: "coffee", label: "Kaffe", icon: Coffee, keywords: "coffee kaffe" },
  { id: "compass", label: "Kompass", icon: Compass, keywords: "compass kompass navigasjon" },
  { id: "cpu", label: "Prosessor", icon: Cpu, keywords: "cpu prosessor maskinvare hardware" },
  { id: "feather", label: "Fjær", icon: Feather, keywords: "feather fjær lett" },
  { id: "film", label: "Film", icon: Film, keywords: "film video" },
  { id: "flame", label: "Flamme", icon: Flame, keywords: "flame flamme hot" },
  { id: "gem", label: "Edelsten", icon: Gem, keywords: "gem ruby edelsten" },
  { id: "gift", label: "Gave", icon: Gift, keywords: "gift gave" },
  { id: "graduation-cap", label: "Skole", icon: GraduationCap, keywords: "graduation skole læring kurs" },
  { id: "hammer", label: "Hammer", icon: Hammer, keywords: "hammer bygg build" },
  { id: "headphones", label: "Hodetelefoner", icon: Headphones, keywords: "headphones lyd podcast" },
  { id: "heart", label: "Hjerte", icon: Heart, keywords: "heart hjerte favoritt" },
  { id: "house", label: "Hus", icon: House, keywords: "house home hjem hus" },
  { id: "joystick", label: "Styrespak", icon: Joystick, keywords: "joystick spill arkade" },
  { id: "key", label: "Nøkkel", icon: Key, keywords: "key nøkkel auth" },
  { id: "layout-dashboard", label: "Dashbord", icon: LayoutDashboard, keywords: "dashboard dashbord admin" },
  { id: "leaf", label: "Blad", icon: Leaf, keywords: "leaf blad natur miljø" },
  { id: "lightbulb", label: "Idé", icon: Lightbulb, keywords: "lightbulb idé" },
  { id: "lock", label: "Lås", icon: Lock, keywords: "lock lås privat" },
  { id: "mail", label: "E-post", icon: Mail, keywords: "mail e-post epost" },
  { id: "map", label: "Kart", icon: MapIcon, keywords: "map kart" },
  { id: "microscope", label: "Mikroskop", icon: Microscope, keywords: "microscope forskning" },
  { id: "moon", label: "Måne", icon: Moon, keywords: "moon måne natt" },
  { id: "mountain", label: "Fjell", icon: Mountain, keywords: "mountain fjell" },
  { id: "newspaper", label: "Avis", icon: Newspaper, keywords: "newspaper avis nyheter blogg" },
  { id: "notebook", label: "Notatbok", icon: Notebook, keywords: "notebook notater" },
  { id: "orbit", label: "Bane", icon: Orbit, keywords: "orbit bane rom" },
  { id: "package", label: "Pakke", icon: Package, keywords: "package pakke npm bibliotek" },
  { id: "palette", label: "Palett", icon: Palette, keywords: "palette palett design farge" },
  { id: "pen-tool", label: "Penn", icon: PenTool, keywords: "pen design tegning" },
  { id: "plane", label: "Fly", icon: Plane, keywords: "plane fly reise" },
  { id: "puzzle", label: "Puslespill", icon: Puzzle, keywords: "puzzle utvidelse plugin" },
  { id: "radio", label: "Radio", icon: Radio, keywords: "radio sending" },
  { id: "satellite", label: "Satellitt", icon: Satellite, keywords: "satellite satellitt" },
  { id: "send", label: "Send", icon: Send, keywords: "send melding" },
  { id: "snowflake", label: "Snøfnugg", icon: Snowflake, keywords: "snowflake snø vinter" },
  { id: "sprout", label: "Spire", icon: Sprout, keywords: "sprout spire vekst" },
  { id: "star", label: "Stjerne", icon: Star, keywords: "star stjerne favoritt" },
  { id: "store", label: "Butikk (bygg)", icon: Store, keywords: "store butikk" },
  { id: "sun", label: "Sol", icon: Sun, keywords: "sun sol" },
  { id: "target", label: "Mål", icon: Target, keywords: "target mål" },
  { id: "trophy", label: "Trofé", icon: Trophy, keywords: "trophy trofé seier" },
  { id: "truck", label: "Lastebil", icon: Truck, keywords: "truck lastebil levering logistikk" },
  { id: "users", label: "Brukere", icon: Users, keywords: "users brukere team" },
  { id: "video", label: "Video", icon: Video, keywords: "video opptak" },
  { id: "wallet", label: "Lommebok", icon: Wallet, keywords: "wallet lommebok økonomi betaling" },
  { id: "wand-sparkles", label: "Tryllestav", icon: WandSparkles, keywords: "wand magi" },
  { id: "wifi", label: "Wi-Fi", icon: Wifi, keywords: "wifi nettverk iot" },
  { id: "zap", label: "Lyn", icon: Zap, keywords: "zap lyn rask energi" },
];

const lucideById = new Map(LUCIDE_PROJECT_ICONS.map((choice) => [choice.id, choice]));
export const lucideProjectIcon = (id: string) => lucideById.get(id);

/** Default grid size (T3 shows 24 before searching). */
export const LUCIDE_DEFAULT_COUNT = 24;

export function searchLucideIcons(query: string): readonly LucideChoice[] {
  const terms = query.toLocaleLowerCase("nb").split(/\s+/).filter(Boolean);
  if (!terms.length) return LUCIDE_PROJECT_ICONS.slice(0, LUCIDE_DEFAULT_COUNT);
  return LUCIDE_PROJECT_ICONS.filter((choice) => {
    const haystack = `${choice.id} ${choice.label} ${choice.keywords}`.toLocaleLowerCase("nb");
    return terms.every((term) => haystack.includes(term));
  });
}

/** 18 swatches, as in T3: grey, then the colour wheel from red to rose. */
export const PROJECT_ICON_COLORS: ReadonlyArray<readonly [label: string, value: string]> = [
  ["Grå", "#6b7280"], ["Rød", "#ef4444"], ["Oransje", "#f97316"], ["Rav", "#f59e0b"], ["Gul", "#eab308"], ["Lime", "#84cc16"],
  ["Grønn", "#22c55e"], ["Smaragd", "#10b981"], ["Blågrønn", "#14b8a6"], ["Cyan", "#06b6d4"], ["Himmelblå", "#0ea5e9"],
  ["Blå", "#3b82f6"], ["Indigo", "#6366f1"], ["Fiolett", "#8b5cf6"], ["Lilla", "#a855f7"], ["Fuksia", "#d946ef"],
  ["Rosa", "#ec4899"], ["Rose", "#f43f5e"],
];

/** Curated emoji grid; anything else goes in the custom field. */
export const PROJECT_EMOJI = [
  "🚀", "✨", "🔥", "⚡", "🧠", "🤖", "🛠️", "🧪", "📦", "🎮", "🎨", "🎵", "📚", "📝", "📊", "💡",
  "🌍", "☁️", "🗄️", "🔒", "🛡️", "🐛", "🌱", "🍀", "🌊", "🏔️", "🌙", "☀️", "⭐", "❤️", "💎", "🎯",
  "🏆", "🛒", "💰", "📱", "💻", "🖥️", "⌨️", "🧩", "🦀", "🐍", "🐳", "🦊", "🐙", "🦄", "🍕", "☕",
] as const;
