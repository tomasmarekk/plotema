using System;
using UnityEngine;
using UnityEngine.Events;

namespace Plotema
{
    /// <summary>One running narrative. Call on the Unity main thread.</summary>
    [DisallowMultipleComponent]
    [AddComponentMenu("Plotema/Story Player")]
    public sealed class PlotemaPlayer : MonoBehaviour
    {
        [SerializeField] private TextAsset story;
        [SerializeField] private bool openOnEnable = true;
        [SerializeField, Tooltip("Apply compatible changes to this story asset during Play Mode.")]
        private bool reloadInPlayMode;
        [SerializeField] private UnityEvent<string> onFrame = new UnityEvent<string>();

        private StorySession session;
        public event Action<StoryFrame> FrameChanged;
        public StoryFrame Current => session?.Current;
        public TextAsset Story => story;
        public bool ReloadInPlayMode => reloadInPlayMode;

        private void OnEnable()
        {
            if (openOnEnable && story != null && session == null) Open(story);
        }

        private void OnDisable()
        {
            session?.Dispose();
            session = null;
        }

        private StorySession Active => session ?? throw new InvalidOperationException("Open a Plotema story first.");

        public void Open(TextAsset asset)
        {
            if (asset == null) throw new ArgumentNullException(nameof(asset));
            OpenBytes(asset.bytes, asset);
        }

        public void OpenBytes(byte[] bytes) => OpenBytes(bytes, null);

        private void OpenBytes(byte[] bytes, TextAsset asset)
        {
            if (!isActiveAndEnabled) throw new InvalidOperationException("Enable the player first.");
            var next = new StorySession(bytes);
            session?.Dispose();
            session = next;
            story = asset;
            Publish(next.Current);
        }

        public void Reimport(TextAsset asset)
        {
            if (asset == null) throw new ArgumentNullException(nameof(asset));
            var frame = Active.Reimport(asset.bytes);
            story = asset;
            Publish(frame);
        }

        public void ApplyStoryUpdate(TextAsset update)
        {
            if (update == null) throw new ArgumentNullException(nameof(update));
            ApplyUpdateBytes(update.bytes);
        }

        public void ApplyUpdateBytes(byte[] update)
        {
            var frame = Active.ApplyUpdate(update);
            story = null;
            Publish(frame);
        }

        public byte[] ExportStory() => Active.ExportStory();
        public void Apply(StoryTurn turn) => Publish(Active.Apply(turn));
        public void Choose(string id) => Publish(Active.Choose(id));
        public void SetLocale(string locale) => Publish(Active.SetLocale(locale));
        public void SetVariable(string id, int value) => Publish(Active.SetVariable(id, value));
        public void SetFlag(string name, bool enabled) => Publish(Active.SetFlag(name, enabled));
        public void Restart() => Publish(Active.Restart());
        public byte[] Save() => Active.Save();
        public void Resume(byte[] save) => Publish(Active.Resume(save));
        public JournalEntry[] Journal(uint after = 0) => Active.Journal(after);

        private void Publish(StoryFrame frame)
        {
            FrameChanged?.Invoke(frame);
            // A listener may already have advanced or disabled this player.
            if (Current == frame) onFrame?.Invoke(frame.SceneId);
        }
    }
}
