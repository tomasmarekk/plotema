import {
  makeBlock as line,
  makeChoice as to,
  makeScene,
  palette,
  type Project,
  type ProductionElement,
  type ProductionTag,
  type Fact,
  type Objective,
  type ObjectiveStage,
  type Scene,
  type Character,
  type Relationship,
  type Storyline,
  type OutlineGroup,
  type Variable,
  type World,
  type WorldKind,
} from "./model.ts"

export const exampleId = "plotema-the-last-signal"
export function example(): Project {
  const variables: Variable[] = [
    {
      id: "trust",
      name: "Trust",
      description: "How far Mara will go on the word of the man claiming to be her brother.",
      kind: "number",
      initial: 0,
      min: 0,
      max: 5,
    },
    {
      id: "evidence",
      name: "Evidence",
      description: "What Mara has to show Ida when the harbourmaster reaches the landing.",
      kind: "enum",
      initial: 0,
      options: ["Unverified", "Radio call", "Logbook"],
    },
    {
      id: "lamp",
      name: "Lamp lit",
      description: "The lantern guides ships to North Point until Mara cuts the power.",
      kind: "switch",
      initial: 1,
    },
  ]
  const characters: Character[] = [
    {
      id: "mara",
      name: "Mara Vale",
      description:
        "The last keeper of North Point. She has spent eleven winters learning the sound of empty water.",
      color: palette[0],
    },
    {
      id: "eli",
      name: "Eli Ward",
      description: "Engineer aboard a ferry that disappeared in 1986. Still on the night watch.",
      color: palette[1],
    },
    {
      id: "ida",
      name: "Ida Finch",
      description: "Harbourmaster. Keeps a list of the drowned in the pocket of her coat.",
      color: palette[2],
    },
  ]
  const scene = (
    id: string,
    title: string,
    heading: string,
    synopsis: string,
    blocks: Scene["blocks"],
    choices: Scene["choices"],
    status: Scene["status"] = "draft",
  ): Scene => ({ ...makeScene(title), id, heading, synopsis, blocks, choices, status })
  const action = (text: string) => line("action", text)
  const voice = (speaker: string, text: string) => line("dialogue", text, speaker)
  const scenes = [
    scene(
      "watch",
      "The Night Watch",
      "INT. LIGHTHOUSE – LANTERN ROOM – NIGHT",
      "A distress call breaks twelve years of radio silence. Mara recognizes the voice on the other end.",
      [
        action(
          "Fog swallows the windows. The great lens turns, washing the room in gold every seven seconds.",
        ),
        action("MARA VALE, 34, leans over a battered receiver. A needle trembles against its stop."),
        voice("eli", "North Point, this is the Meridian. We’ve lost the coast. Can you see us?"),
        action("Mara stops winding the clock. She knows that voice."),
        voice("mara", "Eli?"),
        action("A long wash of static. Then, impossibly close —"),
        voice("eli", "You’re still up. Good. I need you to turn off the light."),
      ],
      [
        {
          ...to("answer", "Answer the call", "contact"),
          logic: {
            mode: "all",
            tests: [],
            effects: [
              { variable: "trust", op: "add", value: 2 },
              { variable: "evidence", op: "set", value: 1 },
            ],
          },
        },
        {
          ...to("log", "Check the logbook", "manifest"),
          logic: { mode: "all", tests: [], effects: [{ variable: "evidence", op: "set", value: 2 }] },
        },
      ],
      "review",
    ),
    scene(
      "answer",
      "A Familiar Voice",
      "INT. LIGHTHOUSE – RADIO DESK – NIGHT",
      "Mara asks the stranger a question only her brother could answer.",
      [
        voice("mara", "What did you leave in my coat the day you sailed?"),
        voice("eli", "The bus fare home. You walked anyway."),
        action("She turns the volume down until she can hear the sea behind him."),
      ],
      [to("stairs")],
      "final",
    ),
    scene(
      "log",
      "The Logbook",
      "INT. LIGHTHOUSE – ARCHIVE – NIGHT",
      "The final entry from the Meridian contains a warning in Mara’s handwriting.",
      [
        action(
          "The page is stiff with salt. Thirty-one names, all crossed out. Below them, in her own hand, a date that hasn’t happened yet.",
        ),
        action("DO NOT GUIDE THEM IN."),
      ],
      [to("stairs")],
      "review",
    ),
    scene(
      "stairs",
      "Footsteps Below",
      "INT. LIGHTHOUSE – STAIRWELL – NIGHT",
      "Ida arrives with a key and an explanation.",
      [
        action("A key scrapes in the lock. IDA FINCH climbs the last three steps, shedding rain."),
        voice("ida", "If he asks you to kill the light, you make him tell you why."),
        voice("mara", "You’ve heard him before."),
        voice("ida", "Every year. Tonight is the first time he’s heard you."),
      ],
      [
        {
          ...to("reef", "Ask Eli about the light", "", "contact"),
          logic: {
            mode: "all",
            tests: [
              { variable: "trust", op: "ge", value: 2 },
              { variable: "evidence", op: "eq", value: 1 },
            ],
            effects: [{ variable: "trust", op: "add", value: 1 }],
          },
        },
        {
          ...to("list", "Show Ida the page", "", "manifest"),
          logic: { mode: "all", tests: [{ variable: "evidence", op: "eq", value: 2 }], effects: [] },
        },
        to("dawn", "Keep the lamp burning"),
      ],
    ),
    scene(
      "reef",
      "The Reef",
      "EXT. LIGHTHOUSE – GALLERY – NIGHT",
      "The beam reveals two incompatible coastlines.",
      [
        voice("eli", "The light is on the wrong side of the reef."),
        action("The beam swings out. For a moment Mara sees her own back, a hundred yards offshore."),
      ],
      [
        {
          ...to("dark", "Cut the power"),
          logic: {
            mode: "all",
            tests: [{ variable: "lamp", op: "eq", value: 1 }],
            effects: [{ variable: "lamp", op: "toggle", value: 0 }],
          },
        },
        to("dawn", "Wait for daylight"),
      ],
    ),
    scene(
      "list",
      "Thirty-One Names",
      "INT. LIGHTHOUSE – LANTERN ROOM – NIGHT",
      "Mara finds a passenger missing from the list.",
      [
        voice("ida", "Count the names again. Slowly."),
        action("The ink moves. A thirty-second name swims up from the paper."),
        voice("mara", "That’s me."),
      ],
      [
        {
          ...to("dark", "Turn off the light"),
          logic: {
            mode: "all",
            tests: [{ variable: "lamp", op: "eq", value: 1 }],
            effects: [{ variable: "lamp", op: "set", value: 0 }],
          },
        },
        to("dawn", "Step away"),
      ],
    ),
    scene(
      "dark",
      "Black Water",
      "EXT. NORTH POINT – NIGHT",
      "A ship comes home in the dark.",
      [
        action(
          "The lens coasts to a stop. Water closes over the rocks. A hundred cabin windows blink awake in the fog.",
        ),
        voice("eli", "There you are."),
        line("transition", "FADE OUT."),
      ],
      [],
    ),
    scene(
      "dawn",
      "First Light",
      "INT. LIGHTHOUSE – DAWN",
      "The radio falls silent. A small keepsake remains.",
      [
        action(
          "The sun comes up over empty water. Mara slips her hand into her coat and finds two coins, still warm.",
        ),
        line("transition", "FADE OUT."),
      ],
      [],
    ),
  ]
  scenes.forEach((s, i) => {
    s.section = i < 3 ? "The Call" : i < 6 ? "The Crossing" : "Aftermath"
  })
  scenes[0].blocks[2].meta = {
    listener: "mara",
    direction: "Close to the microphone, almost a whisper.",
    tags: "Radio, Distress",
    status: "final",
    voice: "recorded",
  }
  scenes[0].blocks[4].meta = { listener: "eli", status: "review", voice: "pending" }
  scenes[0].blocks[6].meta = { listener: "mara", direction: "No static.", status: "draft", voice: "pending" }
  scenes[0].notes = "Keep Eli’s voice dry and close. No radio distortion until Mara says his name."
  characters[0].profile = {
    role: "Protagonist",
    age: "34",
    gender: "Woman",
    occupation: "Lighthouse keeper",
    aliases: "Keeper, North Point",
    goals: "Bring the Meridian home before daylight.",
    conflict:
      "She is the only person who can put out the light, and the only one who knows why it must stay on.",
    personality: "Practical, private, wry. Checks every fact twice.",
    backstory: "Mara took the post the winter after Eli vanished. She has never missed a night on watch.",
    arc: "From maintaining a ritual of grief to choosing whether to let the past return.",
    voice: "Measured. Let the silences grow longer after she recognizes Eli.",
    pronunciation: "MAH-ruh",
    fields: [{ name: "Keepsake", value: "Two coins for the last bus" }],
  }
  characters[1].profile = {
    role: "The caller",
    age: "27",
    gender: "Man",
    occupation: "Marine engineer",
    goals: "Convince Mara to extinguish the lamp.",
    arc: "From asking his sister to save him to letting her choose who comes home.",
    voice: "Conversational, slightly breathless. No ghostly echo.",
    aliases: "Meridian",
  }
  characters[2].profile = {
    role: "Witness",
    age: "63",
    gender: "Woman",
    occupation: "Harbourmaster",
    goals: "Keep the shipping lane open.",
    voice: "Low and deliberate, with the patience of a teacher.",
  }
  const storylines: Storyline[] = [
    {
      id: "signal",
      title: "The distress call",
      color: palette[0],
      status: "review",
      summary: "Can the lost ferry find its way back to shore?",
      beats: [
        {
          id: "signal-a",
          title: "Break the silence",
          sceneId: "watch",
          description: "The missing ferry calls the lighthouse.",
          status: "review",
        },
        {
          id: "signal-b",
          payoff: { setups: ["signal-a"], mode: "all", required: false },
          title: "Verify the caller",
          sceneId: "answer",
          description: "Mara tests a memory only Eli could have.",
          status: "final",
        },
        {
          id: "signal-c",
          title: "Two coastlines",
          sceneId: "reef",
          description: "The beam shows a different North Point.",
          status: "draft",
        },
        {
          id: "signal-d",
          payoff: { setups: ["signal-a"], mode: "all", required: false },
          title: "Landfall",
          sceneId: "dark",
          description: "Cabin lights replace the beacon.",
          status: "draft",
        },
      ],
    },
    {
      id: "manifest",
      title: "The missing name",
      color: palette[1],
      status: "draft",
      summary: "Who has already crossed the water?",
      beats: [
        {
          id: "manifest-a",
          title: "A warning in ink",
          sceneId: "log",
          description: "The keeper finds her own handwriting dated tomorrow.",
          status: "review",
        },
        {
          id: "manifest-b",
          title: "Ida knows",
          sceneId: "stairs",
          description: "A witness confirms the pattern.",
          status: "draft",
        },
        {
          id: "manifest-c",
          payoff: { setups: ["manifest-a", "manifest-b"], mode: "all", required: false },
          title: "The last passenger",
          sceneId: "list",
          description: "Mara finds her name on the manifest.",
          status: "draft",
        },
      ],
    },
    {
      id: "fare",
      title: "A debt between siblings",
      color: palette[2],
      status: "draft",
      summary: "A small gift outlasts the night.",
      beats: [
        {
          id: "fare-a",
          title: "Recognition",
          sceneId: "watch",
          description: "Mara hears her brother again.",
          status: "review",
        },
        {
          id: "fare-b",
          title: "The bus fare",
          sceneId: "answer",
          description: "Two coins in a pocket prove a family connection.",
          status: "review",
        },
        {
          id: "fare-c",
          title: "A choice",
          sceneId: "stairs",
          description: "Ida forces Mara to question the cost of a rescue.",
          status: "draft",
        },
        {
          id: "fare-d",
          payoff: { setups: ["fare-b"], mode: "all", required: true },
          title: "A parting gift",
          sceneId: "dawn",
          description: "The coins become tangible.",
          status: "draft",
        },
      ],
    },
  ]
  const pins = [
    [14, 53],
    [33, 26],
    [33, 76],
    [51, 49],
    [68, 24],
    [68, 74],
    [86, 40],
    [86, 65],
  ]
  scenes.forEach((s, i) => {
    s.locationId = "north-point"
    s.pin = { x: pins[i][0] / 100, y: pins[i][1] / 100 }
  })
  const locations = [
    {
      id: "north-point",
      name: "North Point",
      description:
        "A lighthouse at the end of a narrow causeway. The outgoing tide covers the path for seven hours. Beyond the point lies the reef.",
    },
  ]
  const relationships: Relationship[] = [
    {
      id: "siblings",
      from: "mara",
      to: "eli",
      label: "Younger sister",
      tone: "mixed",
      turns: [
        {
          id: "answer-trust",
          sceneId: "answer",
          label: "Believes him",
          tone: "warm",
          description:
            "He remembers the bus fare. For the first time in twelve years, she can speak to her brother.",
        },
        {
          id: "log-doubt",
          sceneId: "log",
          label: "Suspects a trap",
          tone: "tense",
          description:
            "The warning is in her own hand. If the man on the radio is Eli, why would she tell herself to leave him there?",
        },
        {
          id: "reef-debt",
          sceneId: "reef",
          label: "Shares his burden",
          tone: "mixed",
          description: "Now she knows what the light costs him.",
        },
        {
          id: "dawn-loss",
          sceneId: "dawn",
          label: "Lets him go",
          tone: "warm",
          description: "The coins in her pocket are enough.",
        },
      ],
      description: "She remembers the last time he left. He thinks it was yesterday.",
    },
    {
      id: "guardians",
      from: "ida",
      to: "mara",
      label: "Former supervisor",
      tone: "neutral",
      turns: [
        {
          id: "stairs-secret",
          sceneId: "stairs",
          label: "Breaks her silence",
          tone: "mixed",
          description: "For years she let Mara believe she was the only one hearing the call.",
        },
      ],
      description: "Ida trained Mara and kept the old watch logs hidden.",
    },
  ]
  const group = (
    id: string,
    title: string,
    kind: OutlineGroup["kind"],
    summary: string,
    children: (string | OutlineGroup)[],
  ): OutlineGroup => ({
    type: "group",
    id,
    title,
    kind,
    summary,
    children: children.map((child) =>
      typeof child === "string" ? { type: "scene" as const, id: child } : child,
    ),
  })
  const outline = [
    group("call", "The Call", "act", "Establish the lighthouse, the caller and the price of believing him.", [
      "watch",
      group("verify", "The lost ferry", "sequence", "Two ways to question a voice from the past.", [
        "answer",
        "log",
      ]),
    ]),
    group("crossing", "The Crossing", "act", "Test the caller’s story before the light comes round again.", [
      "stairs",
      group(
        "testimony",
        "Conflicting accounts",
        "conversation",
        "Mara compares her memory to the register.",
        ["reef", "list"],
      ),
    ]),
    group("aftermath", "Aftermath", "act", "Show the consequence of Mara’s decision.", ["dark", "dawn"]),
  ]
  for (const node of outline)
    for (const child of node.children)
      if (child.type === "group")
        for (const item of child.children) {
          const scene = scenes.find((s) => s.id === item.id)
          if (scene) scene.section = child.title
        }
  scenes[0].shots = signalShots(scenes[0])
  return {
    outline,
    world: islandWorld(),
    variables,
    storylines,
    locations,
    relationships,
    characterArcs: signalArcs(),
    objectives: islandObjectives(scenes[0]),
    facts: signalFacts(scenes),
    ...signalBreakdown(scenes),
    id: exampleId,
    title: "The Last Signal",
    scenes,
    characters,
    revision: 0,
    updatedAt: 0,
  }
}

export function signalArcs(): NonNullable<Project["characterArcs"]> {
  const turn = (
    id: string,
    sceneId: string | undefined,
    title: string,
    value: number,
    motivation: string,
    action: string,
    outcome: string,
    expected?: number,
  ) => ({
    id,
    sceneId,
    title,
    value,
    motivation,
    action,
    outcome,
    expected,
  })
  return [
    {
      id: "faith",
      characterId: "mara",
      storylineId: "signal",
      title: "Trust in the caller",
      low: "A stranger",
      high: "My brother",
      initial: -2,
      description:
        "Can Mara recognize Eli by his voice alone? Each piece of evidence gives her a different reason to touch the switch.",
      points: [
        turn(
          "recognition",
          "watch",
          "A familiar voice",
          1,
          "She wants to hear him say her name again.",
          "She stops winding the clock.",
          "The silence gives him room to speak.",
        ),
        turn(
          "fare",
          "answer",
          "The bus fare",
          4,
          "She needs a memory no stranger could know.",
          "She listens to his story about the coins.",
          "For a moment she believes he can come home.",
          1,
        ),
        turn(
          "warning",
          "log",
          "Her own handwriting",
          -4,
          "She needs proof that the ferry ever called.",
          "She checks the logbook.",
          "Her own warning makes him sound like a stranger.",
          1,
        ),
        turn(
          "key",
          "stairs",
          "Ida has heard him too",
          2,
          "Mara wants someone to confirm what she heard.",
          "She lets Ida into the lantern room.",
          "Ida knows the voice. Can Mara still trust her own warning?",
          4,
        ),
        turn(
          "double",
          "reef",
          "The other shore",
          5,
          "She wants to see what he sees.",
          "She steps outside the lantern room.",
          "She accepts his account of the reef.",
        ),
        turn(
          "passenger",
          "list",
          "Her name on the page",
          -3,
          "She fears the list is incomplete.",
          "She counts the names with Ida.",
          "She sees the cost of letting the ship through.",
        ),
        turn(
          "return",
          "dark",
          "A light on the water",
          5,
          "She has to know who is aboard.",
          "She cuts the power.",
          "He sees her.",
        ),
        turn(
          "silver",
          "dawn",
          "Warm coins",
          3,
          "She wants something left of him.",
          "She keeps the light burning.",
          "There is just enough evidence to stop searching.",
        ),
        turn("echo", undefined, "One last call", 0, "What would change if the radio rang again?", "", ""),
      ],
    },
    {
      id: "duty",
      characterId: "mara",
      storylineId: "fare",
      title: "Duty to the living",
      low: "Follow Eli",
      high: "Guard the coast",
      initial: 4,
      description: "When does an act of rescue become a betrayal of the people on shore?",
      points: [
        turn(
          "leave",
          "watch",
          "An impossible request",
          2,
          "She promised to keep watch.",
          "She leaves the clock unwound.",
          "The beam keeps turning.",
        ),
        turn(
          "believe",
          "answer",
          "An old debt",
          -2,
          "She has waited twelve years to repay him.",
          "She takes the call.",
          "The ships on the coast feel distant.",
        ),
        turn(
          "vow",
          "log",
          "A warning kept",
          5,
          "The warning is in her own hand.",
          "She takes the book with her.",
          "Her duty seems clear.",
        ),
        turn(
          "doubt",
          "stairs",
          "Who needs saving?",
          1,
          "She needs to know what Ida has been keeping from her.",
          "She asks how often the voice has come.",
          "She hesitates.",
        ),
        turn("release", "dark", "The switch", -5, "", "She shuts down the lamp.", "The coast goes dark."),
        turn(
          "hold",
          "dawn",
          "The watch continues",
          5,
          "",
          "She stays at her post.",
          "The beam survives the night.",
        ),
      ],
    },
    {
      id: "silence",
      characterId: "ida",
      storylineId: "signal",
      title: "The keeper’s secret",
      low: "Protect Mara",
      high: "Tell the truth",
      initial: -5,
      description: "Ida knows who has been calling every year. How much will she let Mara find out?",
      points: [
        turn(
          "key",
          "stairs",
          "Break the silence",
          0,
          "Mara can answer him now.",
          "Ida admits she has heard Eli before.",
          "Mara has another witness.",
        ),
        turn(
          "count",
          "list",
          "Count again",
          4,
          "Mara must see the price for herself.",
          "She makes Mara count the names.",
          "The last name changes everything.",
        ),
      ],
    },
  ]
}

export function signalShots(scene: Scene, images: string[] = []): NonNullable<Scene["shots"]> {
  const panel = (id: string, line: number, durationMs: number, action: string, i: number) => ({
    id,
    action,
    durationMs,
    imageId: images[i],
    lineId: scene.blocks[line]?.id,
  })
  return [
    {
      id: "tower",
      title: "Across the shoals",
      framing: "Extreme wide",
      movement: "Locked off",
      lens: "24 mm",
      setup: "Cliff edge",
      minutes: 35,
      notes: "Time the sweep of the beam to the first sound of the receiver.",
      castIds: [],
      panels: [
        panel(
          "beam",
          0,
          2700,
          "The light cuts through fog. Leave space on the left for the ship that never appears.",
          0,
        ),
      ],
    },
    {
      id: "needle",
      title: "Carrier wave",
      framing: "Insert",
      movement: "Push in",
      lens: "90 mm macro",
      setup: "Radio desk",
      minutes: 20,
      notes: "Use the clean plate before misting the glass.",
      castIds: [],
      panels: [
        panel("dial", 1, 2800, "The needle hits the stop. Let the mechanical buzz rise.", 1),
        panel("signal", 2, 1900, "Hold on the meter as the voice breaks through.", 1),
      ],
    },
    {
      id: "listening",
      title: "Recognition",
      framing: "Close-up",
      movement: "Slow push",
      lens: "75 mm",
      setup: "Window side",
      minutes: 25,
      notes: "Play the silence before Mara answers. Keep Eli out of frame.",
      castIds: ["mara"],
      panels: [
        panel("listening-eye", 2, 4857, "Stay on the listener. The words register before she moves.", 2),
        panel("silence", 3, 2190, "Her hand goes still. Catch the light in her eyes.", 2),
      ],
    },
    {
      id: "static",
      title: "The pause",
      framing: "Insert",
      movement: "Static",
      lens: "90 mm macro",
      setup: "Radio desk",
      minutes: 5,
      notes: "Take a second pass with the lamp off.",
      castIds: [],
      panels: [panel("hiss", 5, 1300, "The needle drops. The desk falls into shadow.", 1)],
    },
    {
      id: "warning",
      title: "Keep the light on",
      framing: "Wide",
      movement: "Locked off",
      lens: "24 mm",
      setup: "Cliff edge",
      minutes: 10,
      notes: "Hold the outgoing frame for the dialogue choice.",
      castIds: [],
      panels: [
        panel(
          "night",
          6,
          5526,
          "Outside, the light sweeps the water again. His last words carry over the sea.",
          0,
        ),
      ],
    },
  ]
}

export function signalBreakdown(scenes: Scene[]) {
  const elements: ProductionElement[] = [
    {
      id: "fare-coins",
      name: "Bus fare coins",
      category: "Props",
      entryId: "bus-fare",
      status: "active",
      owner: "Art department",
      notes:
        "Matching pair of nickel coins, one smooth and one with a milled edge. Keep an identical pair for inserts.",
    },
    {
      id: "work-coat",
      name: "Keeper’s coat",
      category: "Wardrobe",
      entryId: "coat",
      status: "ready",
      owner: "Costume",
      notes: "Navy wool with a working left pocket. Check the lining before the close-up.",
    },
    {
      id: "signal-hiss",
      name: "Radio static",
      category: "Sound",
      status: "active",
      owner: "Audio",
      notes: "Separate loop and fade so the transition can follow the timing of the call.",
    },
    {
      id: "return-lens",
      name: "Rotating lighthouse beam",
      category: "Lighting",
      status: "ready",
      owner: "Lighting",
      notes: "Seven-second rotation. Match the speed in interiors and on the gallery.",
    },
    {
      id: "mirror-sea",
      name: "Second coastline",
      category: "Visual effects",
      status: "planned",
      owner: "Compositing",
      notes: "Hold the second horizon for one rotation.",
    },
    {
      id: "needle",
      name: "Receiver needle",
      category: "Animation",
      status: "planned",
      owner: "",
      notes: "Tremor needs a short loop and a clean stop.",
    },
    {
      id: "log-page",
      name: "Manifest page",
      category: "Props",
      status: "active",
      owner: "Art department",
      notes: "Prepare the initial list and the altered version.",
    },
    {
      id: "ink-reveal",
      name: "Moving ink",
      category: "Visual effects",
      status: "planned",
      owner: "",
      notes: "Reveal the last name without changing the others.",
    },
    {
      id: "mist",
      name: "Fog",
      category: "Visual effects",
      status: "ready",
      owner: "Atmosphere",
      notes: "Reuse the exterior layer across the island.",
    },
    {
      id: "radio-mix",
      name: "Filtered voice",
      category: "Sound",
      status: "planned",
      owner: "Audio",
      notes: "Supply a clean version and a radio version.",
    },
  ]
  const breakdown: ProductionTag[] = []
  function tag(elementId: string, sceneId: string, line: number, quote: string, quantity = 1, notes = "") {
    const block = scenes.find((s) => s.id === sceneId)?.blocks[line]
    const start = block?.text.indexOf(quote) ?? -1
    if (!block || start < 0) return
    breakdown.push({
      id: elementId + "-" + sceneId,
      elementId,
      quantity,
      notes,
      anchor: { sceneId, blockId: block.id, start, quote },
    })
  }
  tag("fare-coins", "answer", 1, "bus fare", 2, "Dialogue reference only. Hold the insert until dawn.")
  tag("fare-coins", "dawn", 0, "two coins", 2, "Close-up in Mara’s palm.")
  tag("work-coat", "answer", 0, "my coat")
  tag("work-coat", "dawn", 0, "coat", 1, "Use the left pocket.")
  tag("signal-hiss", "watch", 5, "static")
  tag("return-lens", "watch", 0, "great lens")
  tag("return-lens", "reef", 1, "beam")
  tag("return-lens", "dark", 0, "lens")
  tag("mirror-sea", "reef", 1, "her own back")
  tag("needle", "watch", 1, "needle")
  tag("log-page", "log", 0, "page")
  tag("log-page", "list", 1, "paper")
  tag("ink-reveal", "list", 1, "ink moves")
  tag("mist", "watch", 0, "Fog")
  breakdown.push({
    id: "voice-watch",
    elementId: "radio-mix",
    quantity: 1,
    anchor: { sceneId: "watch" },
    notes: "Use the same filter on both transmissions.",
  })
  return { elements, breakdown }
}

export function signalFacts(scenes: Scene[]): Fact[] {
  const line = (scene: string, index: number) => scenes.find((s) => s.id === scene)?.blocks[index]?.id
  return [
    {
      id: "signal-proof",
      title: "The caller remembers the bus fare",
      notes:
        "The coins at dawn echo Eli’s answer. Does that payoff still work if Mara checked the logbook instead?",
      initial: ["eli"],
      events: [
        {
          id: "proof-shared",
          blockId: line("answer", 1),
          kind: "tell",
          characterId: "eli",
          recipientId: "mara",
        },
        { id: "proof-check", blockId: line("dawn", 0), kind: "knows", characterId: "mara" },
      ],
    },
    {
      id: "signal-name",
      title: "Mara’s name is on the manifest",
      notes:
        "Hold the discovery until the ink moves. Mara should be able to read her name before she says it.",
      initial: ["ida"],
      events: [
        { id: "name-hidden", blockId: line("list", 0), kind: "unaware", characterId: "mara" },
        { id: "name-seen", blockId: line("list", 1), kind: "learn", characterId: "mara" },
        { id: "name-spoken", blockId: line("list", 2), kind: "knows", characterId: "mara" },
      ],
    },
    {
      id: "signal-return",
      title: "The call comes every year",
      notes: "Ida knows the pattern. Mara has only heard one call.",
      initial: ["ida"],
      events: [
        { id: "return-unaware", blockId: line("stairs", 1), kind: "unaware", characterId: "mara" },
        {
          id: "return-shared",
          blockId: line("stairs", 3),
          kind: "tell",
          characterId: "ida",
          recipientId: "mara",
        },
        { id: "return-known", blockId: line("stairs", 3), kind: "knows", characterId: "mara" },
      ],
    },
  ]
}

function islandObjectives(watch: Scene): Objective[] {
  const stage = (
    id: string,
    title: string,
    text: string,
    trigger: string,
    requires: string[] = [],
    outcome: ObjectiveStage["outcome"] = "active",
  ): ObjectiveStage => ({
    id,
    title,
    text,
    notes: "",
    requires,
    outcome,
    mode: "all",
    trigger: { kind: "scene", target: trigger },
  })
  return [
    {
      id: "guide-home",
      title: "Bring the Meridian home",
      characterId: "mara",
      locationId: "north-point",
      storylineId: "signal",
      published: false,
      notes:
        "Both leads bring Mara to the stairwell. Keep each route open until she makes a decision about the lamp.",
      stages: [
        stage(
          "signal-heard",
          "Pick up the distress call",
          "A ferry is calling North Point. The voice on the radio belongs to my brother.",
          "watch",
        ),
        {
          ...stage(
            "call-answered",
            "Establish contact",
            "Eli wants me to turn off the light. I need to know why.",
            "answer",
            ["signal-heard"],
          ),
          trigger: { kind: "choice", target: watch.choices[0].id },
        },
        {
          ...stage(
            "manifest-found",
            "Find the sailing record",
            "The Meridian sailed twelve years ago. Why is its call sign in tonight’s log?",
            "log",
            ["signal-heard"],
          ),
          trigger: { kind: "choice", target: watch.choices[1].id },
        },
        {
          ...stage(
            "key-arrives",
            "Meet Ida on the stairs",
            "Ida has heard the call before. She might know how to bring them back.",
            "stairs",
            ["call-answered", "manifest-found"],
          ),
          mode: "any",
          notes:
            "Let the sound of the key interrupt the radio. This is the first point where the paths meet.",
        },
        stage(
          "homecoming",
          "Guide the ferry through",
          "The light is out. I can see the windows of the Meridian.",
          "dark",
          ["key-arrives"],
          "completed",
        ),
        stage(
          "at-dawn",
          "Lose the signal",
          "The channel went quiet at dawn. The ferry never came in.",
          "dawn",
          ["key-arrives"],
          "failed",
        ),
      ],
    },
    {
      id: "name-missing",
      title: "Read the last name",
      characterId: "ida",
      storylineId: "manifest",
      published: false,
      notes: "Ida knows who is missing from the list. Keep the reveal on the logbook route.",
      stages: [
        stage(
          "signed-page",
          "Recover the page",
          "The ink is still wet. I should show the page to Ida.",
          "log",
        ),
        stage(
          "name-seen",
          "Compare the names",
          "The last name on the list is mine.",
          "list",
          ["signed-page"],
          "completed",
        ),
        stage(
          "page-lost",
          "Leave the page unread",
          "The paper dried before I could read the last line.",
          "dawn",
          ["signed-page"],
          "failed",
        ),
      ],
    },
  ]
}
function islandWorld(): World {
  const link = (kind: WorldKind, target: string, label: string) => ({ kind, target, label })
  return {
    templates: [
      {
        id: "object",
        name: "Object",
        color: palette[1],
        fields: [
          {
            id: "use",
            name: "Story function",
            kind: "list",
            options: [
              { id: "keepsake", name: "Keepsake" },
              { id: "record", name: "Record" },
              { id: "equipment", name: "Equipment" },
              { id: "wardrobe", name: "Wardrobe" },
            ],
          },
          { id: "material", name: "Material", kind: "text" },
          { id: "quantity", name: "Quantity", kind: "number" },
          { id: "insert", name: "Close-up required", kind: "switch" },
          { id: "continuity", name: "Continuity", kind: "paragraph" },
        ],
      },
      {
        id: "organization",
        name: "Organization",
        color: palette[0],
        fields: [
          { id: "duty", name: "Responsibility", kind: "text" },
          { id: "mark", name: "Identifying mark", kind: "text" },
          { id: "practice", name: "Working practice", kind: "paragraph" },
        ],
      },
      {
        id: "event",
        name: "Event",
        color: palette[2],
        fields: [
          {
            id: "period",
            name: "Timeline",
            kind: "list",
            options: [
              { id: "past", name: "Before the story" },
              { id: "tonight", name: "Tonight" },
              { id: "possible", name: "Possible ending" },
            ],
          },
          { id: "when", name: "Time cue", kind: "text" },
          { id: "witness", name: "Point of view", kind: "text" },
          { id: "limit", name: "What remains unknown", kind: "paragraph" },
        ],
      },
      {
        id: "vessel",
        name: "Vessel",
        color: palette[3],
        fields: [
          { id: "service", name: "Service", kind: "text" },
          { id: "year", name: "Last confirmed year at sea", kind: "number" },
          { id: "livery", name: "Livery", kind: "text" },
          { id: "sound", name: "Sound signature", kind: "paragraph" },
        ],
      },
      {
        id: "belief",
        name: "Local belief",
        color: palette[4],
        fields: [
          { id: "saying", name: "Local saying", kind: "text" },
          { id: "source", name: "Passed down by", kind: "text" },
          { id: "reading", name: "Possible interpretation", kind: "paragraph" },
        ],
      },
    ],
    entries: [
      {
        id: "bus-fare",
        templateId: "object",
        name: "Bus fare",
        aliases: "Two coins, Last bus fare",
        tags: "Family, Memory, Dawn",
        description:
          "Eli slipped two coins into Mara’s pocket so she could catch the last bus from the quay. Twelve years later he still remembers that she walked home.",
        status: "review",
        values: {
          use: "keepsake",
          material: "Worn nickel, one smooth rim and one milled",
          quantity: 2,
          insert: true,
          continuity:
            "Keep both coins out of sight until dawn. Let Mara turn the ridged one under her thumb before she opens her hand. The warmth takes her by surprise.",
        },
        links: [
          link("entry", "coat", "Kept in"),
          link("character", "eli", "Left by"),
          link("scene", "dawn", "Found at dawn in"),
          link("storyline", "fare", "Recurring motif in"),
        ],
        assetIds: [],
      },
      {
        id: "coat",
        templateId: "object",
        name: "Mara’s coat",
        aliases: "Keeper’s coat, My coat",
        tags: "Family, Wardrobe",
        description:
          "A blue work coat with the sleeves turned back. Mara has replaced the lining twice. Each time she has unpicked the old left pocket and sewn it into the new cloth.",
        status: "final",
        values: {
          use: "wardrobe",
          material: "Navy wool with a faded cotton pocket",
          quantity: 1,
          insert: false,
          continuity: "The keeper reaches into the left pocket. Ida keeps her own folded paper on the right.",
        },
        links: [
          link("character", "mara", "Worn by"),
          link("scene", "answer", "Test of memory in"),
          link("scene", "dawn", "Worn at sunrise in"),
        ],
        assetIds: [],
      },
      {
        id: "lens",
        templateId: "object",
        name: "Lantern lens",
        aliases: "Great lens, The lens",
        tags: "Beacon, Light, Timing",
        description:
          "Every seven seconds a bar of gold crosses the room. Mara knows the length of the interval well enough to wind the clock in the dark between sweeps.",
        status: "final",
        values: {
          use: "equipment",
          material: "Stepped glass in a brass cradle",
          quantity: 1,
          insert: false,
          continuity:
            "When the power goes, the beam dies at once. Let the heavy glass turn a little farther.",
        },
        links: [
          link("variable", "lamp", "Beam controlled by"),
          link("location", "north-point", "Mounted at"),
          link("scene", "reef", "Reveals the double in"),
          link("scene", "dark", "Coasts to rest in"),
          link("entry", "second-shore", "Figures in"),
        ],
        assetIds: [],
      },
      {
        id: "receiver",
        templateId: "object",
        name: "Radio receiver",
        aliases: "Battered receiver, Radio desk",
        tags: "Sound, Radio, Watch",
        description:
          "Years of salt have lifted the paint around the dial. A pencil mark tells the keeper where to leave the volume when she goes to wind the clock.",
        status: "review",
        values: {
          use: "equipment",
          material: "Painted steel, cloudy meter glass",
          quantity: 1,
          insert: true,
          continuity:
            "The needle hits its stop before the first word. On the call route Mara turns the knob below the pencil mark to listen for water behind the voice.",
        },
        links: [
          link("scene", "watch", "First heard in"),
          link("entry", "open-channel", "Carries"),
          link("variable", "evidence", "Source of radio evidence for"),
        ],
        assetIds: [],
      },
      {
        id: "logbook",
        templateId: "object",
        name: "Watch logbook",
        aliases: "Logbook, Watch register",
        tags: "Archive, Handwriting, Evidence",
        description:
          "The missing ferry’s page opens flat under its own weight. The last line has the same cramped capitals Mara uses when her hands are cold. The date belongs to tomorrow.",
        status: "review",
        values: {
          use: "record",
          material: "Buckram boards and salt-stiffened paper",
          quantity: 1,
          insert: true,
          continuity:
            "Start with thirty-one crossed-out names. Leave room above the warning for one more. The new name appears only after Ida asks for a recount.",
        },
        links: [
          link("entry", "meridian", "Records the loss of"),
          link("scene", "log", "Opened in"),
          link("scene", "list", "Changes in"),
          link("variable", "evidence", "Provides written proof for"),
          link("storyline", "manifest", "Central record in"),
        ],
        assetIds: [],
      },
      {
        id: "key",
        templateId: "object",
        name: "Harbour key",
        aliases: "Spare key, A key",
        tags: "Access, Sound",
        description:
          "Ida carries the spare on a loop of red sail twine. One tooth catches halfway round. Mara can tell who is at the door by the scrape and the pause that follows.",
        status: "final",
        values: {
          use: "equipment",
          material: "Pitted brass, red twine",
          quantity: 1,
          insert: false,
          continuity: "Hear the key from upstairs. Hold the silence until Ida reaches the last three steps.",
        },
        links: [
          link("character", "ida", "Carried by"),
          link("location", "north-point", "Unlocks"),
          link("scene", "stairs", "Announces Ida in"),
        ],
        assetIds: [],
      },
      {
        id: "pocket-list",
        templateId: "object",
        name: "Ida’s list",
        aliases: "List of the drowned, Pocket list",
        tags: "Archive, Grief, Witness",
        description:
          "A handwritten roll of the drowned, folded small enough for a coat pocket. Ida has reinforced each crease with a strip of transparent tape.",
        status: "draft",
        values: {
          use: "record",
          material: "Thin paper, yellowing tape",
          quantity: 1,
          insert: false,
          continuity:
            "Ida can feel for the fold through her coat. Keep the paper inside. The changing names belong to the page Mara brings up from the archive.",
        },
        links: [
          link("character", "ida", "Copied by"),
          link("entry", "logbook", "Private counterpart to"),
          link("storyline", "manifest", "Second account in"),
        ],
        assetIds: [],
      },
      {
        id: "harbour-office",
        templateId: "organization",
        name: "Harbour Office",
        aliases: "Quay office, Harbour watch",
        tags: "Port, Records, Duty",
        description:
          "The office above the landing keeps a ledger of departures. A narrow second column is reserved for the time each vessel makes it home.",
        status: "final",
        values: {
          duty: "Keep the shipping lane open and account for returning vessels",
          mark: "A black tide line across a blue stamp",
          practice:
            "At the end of a watch, copy every line with a blank arrival time onto a fresh sheet. The Meridian has made that journey on paper for twelve years.",
        },
        links: [
          link("character", "ida", "Run by"),
          link("entry", "key", "Issues"),
          link("location", "north-point", "Oversees"),
          link("entry", "last-sailing", "Keeps the record of"),
        ],
        assetIds: [],
      },
      {
        id: "ferry-company",
        templateId: "organization",
        name: "Sound Ferry Company",
        aliases: "Sound Ferries, Packet office",
        tags: "Port, Passage, Work",
        description:
          "The company printed its winter timetable on the backs of bus tickets. The last connection allowed nine minutes to get from the gangway to the top of the hill.",
        status: "draft",
        values: {
          duty: "Run the night crossing and arrange onward travel",
          mark: "Two white chevrons on a green funnel",
          practice:
            "The purser hands a copy of the sailing list to the clerk on the quay. Once the gangway is up, changes go through by radio.",
        },
        links: [
          link("entry", "meridian", "Operated"),
          link("entry", "harbour-office", "Filed sailing lists with"),
          link("character", "eli", "Employed"),
        ],
        assetIds: [],
      },
      {
        id: "last-sailing",
        templateId: "event",
        name: "Last sailing",
        aliases: "Final crossing, The day you sailed",
        tags: "Family, Departure, 1986",
        description:
          "Eli was on the night watch. By the time Mara set off up the hill, the ferry had drawn away from the quay. She took the long road that kept the cabin lights in sight.",
        status: "review",
        values: {
          period: "past",
          when: "1986, twelve years before the call",
          witness: "Mara on the road above the landing",
          limit:
            "Mara remembers losing sight of the lights at a bend in the road. She cannot say when the ferry disappeared.",
        },
        links: [
          link("entry", "bus-fare", "Eli leaves behind"),
          link("entry", "meridian", "Last departure of"),
          link("scene", "answer", "Recalled in"),
          link("variable", "trust", "Shared memory builds"),
        ],
        assetIds: [],
      },
      {
        id: "open-channel",
        templateId: "event",
        name: "Open channel",
        aliases: "Distress call, The call",
        tags: "Radio, Witness, Anniversary",
        description:
          "Once a year Ida hears the same request. Tonight, for the first time, the man on the other end waits for Mara to answer.",
        status: "review",
        values: {
          period: "tonight",
          when: "Night watch, between sweeps of the beam",
          witness: "Mara at the receiver, Ida recalling earlier calls",
          limit:
            "The familiar voice can hear Mara. Whether the two of them share the same night is still an open question.",
        },
        links: [
          link("scene", "watch", "Begins in"),
          link("scene", "stairs", "Pattern confirmed in"),
          link("character", "ida", "Heard in earlier years by"),
          link("storyline", "signal", "Starts"),
        ],
        assetIds: [],
      },
      {
        id: "landfall",
        templateId: "event",
        name: "Landfall in darkness",
        aliases: "Ship comes home, Black water",
        tags: "Ending, Light, Return",
        description:
          "For a breath the sea and sky are one black surface. Then a row of lit windows picks out the curve of a ship where Mara expects the rocks.",
        status: "draft",
        values: {
          period: "possible",
          when: "After Mara cuts the power by either route",
          witness: "Mara looking out from the point",
          limit: "The audience hears Eli recognize her. No one steps ashore before the cut.",
        },
        links: [
          link("scene", "dark", "Ending shown in"),
          link("variable", "lamp", "Requires off state for"),
          link("location", "north-point", "Seen from"),
          link("entry", "second-shore", "May fulfil"),
        ],
        assetIds: [],
      },
      {
        id: "meridian",
        templateId: "vessel",
        name: "Meridian",
        aliases: "The Meridian, Lost ferry",
        tags: "Ferry, Passage, 1986",
        description:
          "A night ferry with a long glazed saloon. Children on the hill used to count the yellow windows as she cleared the point. In fog they counted by the gaps between them.",
        status: "final",
        values: {
          service: "Overnight passenger crossing",
          year: 1986,
          livery: "Green funnel, white chevrons and a cream band below the saloon",
          sound:
            "A low engine pulse with a loose fitting that ticks on every fourth beat. Leave room for the wash of the sea behind Eli.",
        },
        links: [
          link("character", "eli", "Engineer on watch"),
          link("storyline", "signal", "Source of"),
          link("entry", "open-channel", "Call sign heard during"),
          link("entry", "landfall", "Possibly sighted at"),
        ],
        assetIds: [],
      },
      {
        id: "warm-silver",
        templateId: "belief",
        name: "Warm silver",
        aliases: "Fare kept warm, Warm coins",
        tags: "Folklore, Family, Return",
        description:
          "On the quay, a traveller leaving before the first bus puts the fare home in someone else’s pocket. The children say the money stays warm until the two meet again.",
        status: "draft",
        values: {
          saying: "Cold in the till, warm in the hand.",
          source: "Families waiting at the bus stop above the quay",
          reading:
            "The coins could still carry the warmth of Eli’s hand. Mara has also spent the whole night in a heavy coat. Leave both explanations open.",
        },
        links: [
          link("entry", "bus-fare", "Explains the warmth of"),
          link("scene", "dawn", "Echoed in"),
          link("storyline", "fare", "Local custom behind"),
        ],
        assetIds: [],
      },
      {
        id: "second-shore",
        templateId: "belief",
        name: "Second shore",
        aliases: "Wrong side of the reef, Two coastlines",
        tags: "Folklore, Reef, Double",
        description:
          "Old hands tell of a place beyond the reef where the keeper stands facing out to sea, just as she does here. From one of the two shores the beam points the wrong way.",
        status: "review",
        values: {
          saying: "If you see your own back, let the light go round again.",
          source: "Keepers handing over the winter watch",
          reading:
            "A second coast could put Eli exactly where he says he is. The glimpse lasts a single sweep and only Mara sees it.",
        },
        links: [
          link("location", "north-point", "Told at"),
          link("scene", "reef", "Glimpsed in"),
          link("character", "mara", "Seen by"),
          link("storyline", "signal", "Possible answer to"),
        ],
        assetIds: [],
      },
    ],
  }
}
