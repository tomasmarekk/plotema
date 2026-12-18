using System.IO;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.UnityLinker;

namespace Plotema.Editor
{
    // Json.NET populates frame properties through reflection in player builds.
    public sealed class StoryLinker : IUnityLinkerProcessor
    {
        public int callbackOrder => 0;

        public string GenerateAdditionalLinkXmlFile(BuildReport report, UnityLinkerBuildPipelineData data)
        {
            var path = Path.GetFullPath("Library/PlotemaRuntime.link.xml");
            File.WriteAllText(path, "<linker><assembly fullname=\"Plotema.Runtime\" preserve=\"all\"/></linker>");
            return path;
        }
    }
}
