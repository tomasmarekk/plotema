using System.Linq;
using Plotema;
using UnityEngine;

[RequireComponent(typeof(PlotemaPlayer))]
public sealed class FerryDemo : MonoBehaviour
{
    public TextAsset ferry;

    private void Start()
    {
        var player = GetComponent<PlotemaPlayer>();
        player.FrameChanged += frame =>
            Debug.Log($"{frame.SceneTitle} · {string.Join(" / ", frame.Lines.Select(l => l.Text))}", this);
        player.Open(ferry);
        player.Apply(new StoryTurn().SetVariable("charge", 5).SetLocale("fr").Choose("light"));
        var checkpoint = player.Save();
        player.Restart();
        player.Resume(checkpoint);
        player.Choose("cross");
        if (player.Current.Status != "ending" || player.Current.SceneId != "west")
            throw new System.InvalidOperationException("The ferry missed the west bank.");
    }
}
