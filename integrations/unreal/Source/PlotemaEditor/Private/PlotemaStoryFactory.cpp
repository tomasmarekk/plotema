#include "PlotemaStoryFactory.h"
#include "HAL/FileManager.h"
#include "Misc/FeedbackContext.h"
#include "Misc/Paths.h"
#include "EditorFramework/AssetImportData.h"
#include "Modules/ModuleManager.h"
#include "PlotemaStory.h"

IMPLEMENT_MODULE(FDefaultModuleImpl, PlotemaEditor)

namespace
{
bool ReadStory(UPlotemaStory* Story, const FString& Path, FFeedbackContext* Warn)
{
    TUniquePtr<FArchive> File(IFileManager::Get().CreateFileReader(*Path));
    if (!File || File->TotalSize() <= 0 || File->TotalSize() > 16 * 1024 * 1024)
    {
        Warn->Logf(ELogVerbosity::Warning, TEXT("Expected a readable Plotema story up to 16 MiB."));
        return false;
    }

    TArray<uint8> Data;
    Data.SetNumUninitialized(static_cast<int32>(File->TotalSize()));
    File->Serialize(Data.GetData(), Data.Num());
    if (File->IsError() || !File->Close()) return false;

    FPlotemaError Error;
    if (Story->Import(MoveTemp(Data), Path, Error)) return true;
    Warn->Logf(ELogVerbosity::Warning, TEXT("Plotema rejected the story (%s). %s"), *Error.Code, *Error.Message);
    return false;
}
}

UPlotemaStoryFactory::UPlotemaStoryFactory()
{
    SupportedClass = UPlotemaStory::StaticClass();
    Formats.Add(TEXT("plotemastory;Plotema runtime story"));
    bEditorImport = true;
    bCreateNew = false;
}

bool UPlotemaStoryFactory::FactoryCanImport(const FString& Filename)
{
    return FPaths::GetExtension(Filename).Equals(TEXT("plotemastory"), ESearchCase::IgnoreCase);
}

UObject* UPlotemaStoryFactory::FactoryCreateFile(UClass* InClass, UObject* InParent, FName InName,
    EObjectFlags Flags, const FString& Filename, const TCHAR* Parms, FFeedbackContext* Warn, bool& bOutOperationCanceled)
{
    bOutOperationCanceled = false;
    auto* Story = FindObject<UPlotemaStory>(InParent, *InName.ToString());
    const bool bNewAsset = Story == nullptr;
    if (bNewAsset) Story = NewObject<UPlotemaStory>(InParent, InClass, InName, Flags);
    if (ReadStory(Story, Filename, Warn ? Warn : GWarn)) return Story;
    if (bNewAsset)
    {
        Story->ClearFlags(RF_Public | RF_Standalone);
        Story->MarkAsGarbage();
    }
    return nullptr;
}

bool UPlotemaStoryFactory::CanReimport(UObject* Obj, TArray<FString>& OutFilenames)
{
    auto* Story = Cast<UPlotemaStory>(Obj);
    if (!Story || !Story->AssetImportData) return false;
    Story->AssetImportData->ExtractFilenames(OutFilenames);
    return true;
}

void UPlotemaStoryFactory::SetReimportPaths(UObject* Obj, const TArray<FString>& NewReimportPaths)
{
    auto* Story = Cast<UPlotemaStory>(Obj);
    if (Story && Story->AssetImportData && NewReimportPaths.Num() == 1)
        Story->AssetImportData->UpdateFilenameOnly(NewReimportPaths[0]);
}

EReimportResult::Type UPlotemaStoryFactory::Reimport(UObject* Obj)
{
    auto* Story = Cast<UPlotemaStory>(Obj);
    if (!Story || !Story->AssetImportData) return EReimportResult::Failed;
    const FString Path = Story->AssetImportData->GetFirstFilename();
    return ReadStory(Story, Path, GWarn) ? EReimportResult::Succeeded : EReimportResult::Failed;
}
