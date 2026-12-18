using System;
using System.Collections;
using System.IO;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.TestTools;

namespace Plotema.Tests
{
    public class RuntimeTests
    {
        private const string Sample = "Packages/com.plotema.runtime/Tests/Editor/Ferry.json";

        [Test]
        public void NativeSessionsRestoreAndRejectIncompatibleChoices()
        {
            var package = AssetDatabase.LoadAssetAtPath<TextAsset>(Sample);
            Assert.IsNotNull(package);
            using var first = new StorySession(package.bytes);
            using var second = new StorySession(package.bytes);
            var start = first.Save();
            var rejected = Assert.Throws<StoryException>(() =>
                first.Apply(new StoryTurn().SetVariable("charge", 0).Choose("light")));
            Assert.AreEqual("unavailable", rejected.Code);
            CollectionAssert.AreEqual(start, first.Save());
            first.Apply(new StoryTurn().SetLocale("fr").Choose("light"));
            second.Resume(first.Save());
            Assert.AreEqual("Juste à temps.", second.Choose("cross").Lines[0].Text);
            Assert.AreEqual("quay", first.Current.SceneId);
        }

        [UnityTest]
        public IEnumerator ReimportDuringPlayKeepsThePreviousDecision()
        {
            yield return new EnterPlayMode();
            var path = "Assets/PlotemaTest-" + Guid.NewGuid().ToString("N") + ".json";
            var host = new GameObject("Story test");
            try
            {
                Assert.IsTrue(AssetDatabase.CopyAsset(Sample, path));
                var asset = AssetDatabase.LoadAssetAtPath<TextAsset>(path);
                Assert.IsNotNull(asset);
                var player = host.AddComponent<PlotemaPlayer>();
                var settings = new SerializedObject(player);
                settings.FindProperty("reloadInPlayMode").boolValue = true;
                settings.ApplyModifiedPropertiesWithoutUndo();
                player.Open(asset);
                player.Choose("light");
                var revision = JObject.Parse(asset.text);
                revision["revision"] = 5;
                revision["strings"]["greeting"] = "Ready to cross?";
                File.WriteAllText(path, revision.ToString(), new System.Text.UTF8Encoding(false));
                AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceSynchronousImport);
                var deadline = Time.realtimeSinceStartup + 5;
                while (player.Current.Revision != 5 && Time.realtimeSinceStartup < deadline)
                    yield return null;
                Assert.AreEqual(5, player.Current.Revision);
                Assert.AreEqual("Ready to cross?", player.Current.Lines[1].Text);
                player.Choose("cross");
                Assert.AreEqual("west", player.Current.SceneId);
            }
            finally
            {
                UnityEngine.Object.Destroy(host);
                AssetDatabase.DeleteAsset(path);
            }
            yield return new ExitPlayMode();
        }
    }
}
