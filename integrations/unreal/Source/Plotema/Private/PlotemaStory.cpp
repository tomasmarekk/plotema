#include "PlotemaStory.h"

#if WITH_EDITOR
#include "EditorFramework/AssetImportData.h"
#include "PlotemaSession.h"
#include "UObject/AssetRegistryTagsContext.h"

void UPlotemaStory::GetAssetRegistryTags(FAssetRegistryTagsContext Context) const
{
    Super::GetAssetRegistryTags(Context);
    if (AssetImportData)
        Context.AddTag(FAssetRegistryTag(SourceFileTagName(), AssetImportData->GetSourceData().ToJson(), FAssetRegistryTag::TT_Hidden));
}

bool UPlotemaStory::Import(TArray<uint8> Bytes, const FString& SourcePath, FPlotemaError& Error)
{
    FPlotemaSession Check;
    FPlotemaFrame Frame;
    if (!Check.Transition(PLOTEMA_OPEN, Bytes, Frame))
    {
        Error = Check.Error;
        return false;
    }
    if (!ProjectId.IsEmpty() && !ProjectId.Equals(Frame.ProjectId, ESearchCase::CaseSensitive))
    {
        Error = { TEXT("wrongPackage"), TEXT("Import a different project as a separate asset.") };
        return false;
    }

    Modify();
    if (!AssetImportData) AssetImportData = NewObject<UAssetImportData>(this);
    AssetImportData->Update(SourcePath);
    Data = MoveTemp(Bytes);
    Title = Frame.Title;
    ProjectId = Frame.ProjectId;
    Revision = Frame.Revision;
    Fingerprint = Frame.Fingerprint;
    MarkPackageDirty();
    Reimported.Broadcast(this);
    return true;
}
#endif
