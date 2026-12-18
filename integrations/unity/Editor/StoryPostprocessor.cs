using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace Plotema.Editor
{
    internal sealed class StoryPostprocessor : AssetPostprocessor
    {
        private static void OnPostprocessAllAssets(string[] importedAssets, string[] deletedAssets,
            string[] movedAssets, string[] movedFromAssetPaths, bool didDomainReload)
        {
            if (!EditorApplication.isPlaying || didDomainReload || importedAssets.Length == 0) return;
            var paths = new HashSet<string>(importedAssets, StringComparer.Ordinal);
            EditorApplication.delayCall += () =>
            {
                if (!EditorApplication.isPlaying) return;
                var players = UnityEngine.Object.FindObjectsByType<PlotemaPlayer>(FindObjectsSortMode.None);
                foreach (var player in players)
                {
                    if (player == null || !player.isActiveAndEnabled || !player.ReloadInPlayMode ||
                        player.Current == null || player.Story == null) continue;
                    var path = AssetDatabase.GetAssetPath(player.Story);
                    if (!paths.Contains(path)) continue;
                    var replacement = AssetDatabase.LoadAssetAtPath<TextAsset>(path);
                    if (replacement == null) continue;
                    try { player.Reimport(replacement); }
                    catch (StoryException e)
                    {
                        Debug.LogWarning($"Plotema kept the previous story ({e.Code}). {e.Message}", player);
                    }
                }
            };
        }
    }
}
