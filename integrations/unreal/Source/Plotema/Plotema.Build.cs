using System.IO;
using UnrealBuildTool;

public class Plotema : ModuleRules
{
    public Plotema(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine" });
        PrivateDependencyModuleNames.AddRange(new[] { "Json", "JsonUtilities", "Projects" });
        string root = Path.Combine(PluginDirectory, "ThirdParty");
        PrivateIncludePaths.Add(root);
        string name = Target.Platform == UnrealTargetPlatform.Win64 ? "plotema_native.dll"
            : Target.Platform == UnrealTargetPlatform.Mac ? "libplotema_native.dylib" : "libplotema_native.so";
        string relative = "ThirdParty/" + Target.Platform.ToString() + "/" + name;
        string library = Path.Combine(PluginDirectory, relative);
        if (!File.Exists(library))
            throw new BuildException("Missing Plotema native library for " + Target.Platform + ". Build the plugin with npm run package:unreal.");
        RuntimeDependencies.Add(library, StagedFileType.NonUFS);
        RuntimeDependencies.Add(Path.Combine(PluginDirectory, "LICENSE"), StagedFileType.NonUFS);
        RuntimeDependencies.Add(Path.Combine(root, "NOTICES.txt"), StagedFileType.NonUFS);
        PrivateDefinitions.Add("PLOTEMA_LIBRARY_PATH=\"" + relative + "\"");
    }
}
