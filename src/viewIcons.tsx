import {
  CalendarRange,
  Brain,
  Columns3,
  FileText,
  FolderTree,
  Globe2,
  Images,
  Layers3,
  ListChecks,
  MapPinned,
  PackageOpen,
  SlidersHorizontal,
  Table2,
  Target,
  Users,
  Variable,
  Workflow,
  AudioLines,
} from "lucide-react"
import type { ReactNode } from "react"
import type { Page } from "./model"

export const viewIcons = {
  script: <FileText />,
  structure: <FolderTree />,
  cards: <Columns3 />,
  storylines: <Layers3 />,
  chronology: <CalendarRange />,
  map: <Workflow />,
  variables: <Variable />,
  objectives: <Target />,
  world: <Globe2 />,
  characters: <Users />,
  knowledge: <Brain />,
  locations: <MapPinned />,
  dialogue: <Table2 />,
  timing: <SlidersHorizontal />,
  recordings: <AudioLines />,
  assets: <Images />,
  delivery: <PackageOpen />,
  storyTests: <ListChecks />,
} satisfies Record<Page, ReactNode>
export const viewTabs = Object.entries(viewIcons) as [Page, ReactNode][]
