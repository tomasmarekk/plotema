using UnrealBuildTool;

public class PlotemaEditor : ModuleRules
{
    public PlotemaEditor(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PrivateDependencyModuleNames.AddRange(new[] {
            "Core", "CoreUObject", "Engine", "UnrealEd", "Plotema", "Kismet", "BlueprintGraph", "Projects"
        });
    }
}
