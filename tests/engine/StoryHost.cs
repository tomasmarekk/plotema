using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Plotema;

internal static class StoryHost
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidDataException(message);
    }

    private static void Reject(Action action, string code)
    {
        try { action(); }
        catch (StoryException e) when (e.Code == code) { return; }
        throw new InvalidDataException("Expected " + code);
    }

    private static byte[] Bytes(JObject document) =>
        Encoding.UTF8.GetBytes(document.ToString(Formatting.None));

    public static void Main()
    {
        var bytes = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "ferry.json"));
        using var a = new StorySession(bytes);
        using var b = new StorySession(bytes);
        var opening = a.Current;
        Check(opening.SceneId == "quay" && opening.Characters.Length == 2, "cast");
        Check(opening.Lines[1].Speaker == "jo" && opening.Lines[1].Listener == "ren", "direction");
        Check(opening.Lines[1].StartMs == 900 && opening.Lines[1].DurationMs == 2000, "timing");
        Check(!opening.Choices.Single(c => c.Id == "cross").Enabled, "locked route");
        var original = a.Save();
        Reject(() => a.Apply(new StoryTurn().SetVariable("charge", 0).SetLocale("fr").Choose("light")), "unavailable");
        Reject(() => a.Apply(new StoryTurn().SetFlag("ready", true).SetVariable("charge", 9)), "invalidValue");
        Check(a.Save().SequenceEqual(original) && a.Current == opening, "atomic rejection");
        var lit = a.Apply(new StoryTurn().SetVariable("charge", 5).SetLocale("fr").Choose("light"));
        Check(lit.Choices.Single(c => c.Id == "cross").Enabled, "unlock");
        Check(lit.Lines[1].Text == "Tu vois l’autre rive ?" && lit.Lines[0].Fallback, "language");
        Check(lit.Variables.Single(v => v.Id == "charge").Value == 4 && lit.Flags.Contains("ready"), "effects");
        Check(!b.Current.Flags.Any() && !opening.Flags.Any(), "independent frames and sessions");
        var save = a.Save();
        b.Resume(save);
        Check(b.Choose("cross").Lines.Single().Text == "Juste à temps.", "resume");
        var update = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "update.bytes"));
        b.Resume(save);
        var updated = b.ApplyUpdate(update);
        Check(updated.Revision == 5 && updated.Lines[1].Text == "Lumière 東京", "story update");
        Check(updated.Variables.Single(v => v.Id == "charge").Value == 4, "retained effects");
        Reject(() => b.ApplyUpdate(update), "wrongPackage");
        var expected = Encoding.UTF8.GetString(bytes).Replace("\"revision\": 4", "\"revision\": 5")
            .Replace("Tu vois l’autre rive ?", "Lumière 東京");
        Check(b.ExportStory().SequenceEqual(Encoding.UTF8.GetBytes(expected)), "exact export");
        using var restored = new StorySession(b.ExportStory());
        Check(restored.Resume(b.Save()).Revision == 5, "restore after patch");
        var story = JObject.Parse(Encoding.UTF8.GetString(bytes));
        story["revision"] = 5;
        story["translations"]["fr"]["greeting"] = "Lumière 🏮 東京";
        var revised = Bytes(story);
        var next = a.Reimport(revised);
        Check(next.Lines[1].Text == "Lumière 🏮 東京" && next.Revision == 5, "UTF-8 hot reload");
        Check(next.Variables.Single(v => v.Id == "charge").Value == 4, "state not applied twice");
        var checkpoint = a.Save();
        var tooLarge = new byte[16 * 1024 * 1024 + 1];
        Reject(() => a.Reimport(tooLarge), "inputTooLarge");
        Reject(() => a.Resume(tooLarge), "inputTooLarge");
        Check(a.Current == next && a.Save().SequenceEqual(checkpoint), "oversized input changed the player");
        Reject(() => a.Resume(save), "wrongPackage");
        story["projectId"] = "unrelated";
        Reject(() => a.Reimport(Bytes(story)), "wrongPackage");
        Check(checkpoint.SequenceEqual(a.Save()), "failed reload changed the checkpoint");
        using var c = new StorySession(revised);
        c.Resume(checkpoint);
        Check(c.Choose("cross").Status == "ending", "migration");
        Check(c.Journal().Length == 0 && c.Restart().Status == "playing", "restart");
        c.Dispose();
        try { c.Refresh(); throw new InvalidOperationException("Disposed session still active"); }
        catch (ObjectDisposedException) { }
        Parallel.For(0, 64, i => {
            using var instance = new StorySession(bytes);
            instance.SetFlag("ready", false);
            instance.SetVariable("charge", i % 5 + 1);
            var frame = instance.Choose("light");
            Check(frame.Variables.Single(v => v.Id == "charge").Value == i % 5, "cross-session contamination");
        });
        Console.WriteLine("Managed and native host passed: effects, localization, migration, rollback, disposal and 64 independent runs.");
    }
}
