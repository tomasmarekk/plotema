namespace Plotema
{
    // A snapshot has no references to native storage. Earlier frames stay
    // readable after the player moves, reloads the story or is disposed.
    public sealed class StoryFrame
    {
        public string ProjectId { get; set; }
        public long Revision { get; set; }
        public string Fingerprint { get; set; }
        public string Title { get; set; }
        public string SceneId { get; set; }
        public string SceneTitle { get; set; }
        public string Status { get; set; }
        public string Locale { get; set; }
        public StoryLine[] Lines { get; set; }
        public StoryCharacter[] Characters { get; set; }
        public StoryChoice[] Choices { get; set; }
        public StoryVariable[] Variables { get; set; }
        public string[] Flags { get; set; }
        public string[] Taken { get; set; }
    }

    public sealed class StoryLine
    {
        public string Id { get; set; }
        public string Kind { get; set; }
        public string Text { get; set; }
        public bool Fallback { get; set; }
        public string Speaker { get; set; }
        public string Listener { get; set; }
        public long StartMs { get; set; }
        public long DurationMs { get; set; }
        public StoryAudio Audio { get; set; }
    }

    public sealed class StoryAudio
    {
        public string Hash { get; set; }
        public string Mime { get; set; }
        public long OffsetMs { get; set; }
    }

    public sealed class StoryCharacter
    {
        public string Id { get; set; }
        public string Name { get; set; }
    }

    public sealed class StoryChoice
    {
        public string Id { get; set; }
        public string Target { get; set; }
        public string Text { get; set; }
        public bool Enabled { get; set; }
        public bool Fallback { get; set; }
    }

    public sealed class StoryVariable
    {
        public string Id { get; set; }
        public string Name { get; set; }
        public string Kind { get; set; }
        public int Value { get; set; }
        public int? Min { get; set; }
        public int? Max { get; set; }
        public string[] Options { get; set; }
    }

    public sealed class JournalEntry
    {
        public string ObjectiveId { get; set; }
        public string StageId { get; set; }
        public string Outcome { get; set; }
        public string Title { get; set; }
        public string Text { get; set; }
        public int Step { get; set; }
    }
}
