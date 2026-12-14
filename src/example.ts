import {
  makeBlock as line,
  makeChoice as to,
  makeScene,
  palette,
  type Project,
  type Scene,
  type Character,
  type Storyline,
  type OutlineGroup,
  type Variable,
} from "./model"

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
  const relationships = [
    {
      id: "siblings",
      from: "mara",
      to: "eli",
      label: "Younger sister",
      description: "She remembers the last time he left. He thinks it was yesterday.",
    },
    {
      id: "guardians",
      from: "ida",
      to: "mara",
      label: "Former supervisor",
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
  return {
    outline,
    variables,
    storylines,
    locations,
    relationships,
    id: exampleId,
    title: "The Last Signal",
    scenes,
    characters,
    revision: 0,
    updatedAt: 0,
  }
}
