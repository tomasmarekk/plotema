#if WITH_DEV_AUTOMATION_TESTS
#include "PlotemaComponent.h"
#include "Misc/Paths.h"
#include "HAL/FileManager.h"
#include "UObject/StrongObjectPtr.h"
#include "PlotemaStory.h"
#include "PlotemaStoryFactory.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_K2.h"
#include "Engine/Blueprint.h"
#include "Interfaces/IPluginManager.h"
#include "K2Node_CallFunction.h"
#include "K2Node_CustomEvent.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/AutomationTest.h"
#include "Misc/FileHelper.h"
#include "Misc/ScopeExit.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPlotemaPlaybackTest, "Plotema.Story.ImportAndPlay",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)

bool FPlotemaPlaybackTest::RunTest(const FString& Parameters)
{
    const auto Plugin = IPluginManager::Get().FindPlugin(TEXT("Plotema"));
    if (!TestTrue(TEXT("Plugin registered"), Plugin.IsValid())) return false;
    FString Source;
    if (!TestTrue(TEXT("Ferry sample"), FFileHelper::LoadFileToString(Source,
        *(Plugin->GetBaseDir() / TEXT("Samples/Ferry.plotemastory"))))) return false;

    const FString Path = FPaths::ConvertRelativePathToFull(FPaths::ProjectIntermediateDir() /
        (FGuid::NewGuid().ToString() + TEXT(".plotemastory")));
    ON_SCOPE_EXIT { IFileManager::Get().Delete(*Path); };
    auto Write = [&Path](const FString& Text)
    {
        return FFileHelper::SaveStringToFile(Text, *Path, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
    };
    if (!TestTrue(TEXT("Temporary copy"), Write(Source))) return false;
    TStrongObjectPtr<UPlotemaStoryFactory> Factory(NewObject<UPlotemaStoryFactory>());
    bool bCanceled = false;
    auto* Story = Cast<UPlotemaStory>(Factory->FactoryCreateFile(UPlotemaStory::StaticClass(),
        GetTransientPackage(), NAME_None, RF_Transient, Path, nullptr, GWarn, bCanceled));
    if (!TestNotNull(TEXT("Imported story asset"), Story)) return false;
    TStrongObjectPtr<UPlotemaStory> ImportedAsset(Story);
    TestEqual(TEXT("Revision"), Story->Revision, int64(4));

    // Construct, compile and execute an actual Blueprint event connected to Choose.
    const FName Name = MakeUniqueObjectName(GetTransientPackage(), UBlueprint::StaticClass(), TEXT("BP_Ferry"));
    auto* BP = FKismetEditorUtilities::CreateBlueprint(UPlotemaComponent::StaticClass(), GetTransientPackage(), Name, BPTYPE_Normal);
    if (!TestNotNull(TEXT("Component Blueprint"), BP)) return false;
    auto* Graph = FBlueprintEditorUtils::FindEventGraph(BP);
    if (!TestNotNull(TEXT("Event graph"), Graph)) return false;
    FGraphNodeCreator<UK2Node_CustomEvent> EventBuilder(*Graph);
    auto* Event = EventBuilder.CreateNode(false);
    Event->CustomFunctionName = TEXT("LightLantern");
    EventBuilder.Finalize();
    FGraphNodeCreator<UK2Node_CallFunction> CallBuilder(*Graph);
    auto* Call = CallBuilder.CreateNode(false);
    Call->SetFromFunction(UPlotemaComponent::StaticClass()->FindFunctionByName(
        GET_FUNCTION_NAME_CHECKED(UPlotemaComponent, Choose)));
    CallBuilder.Finalize();
    auto* Id = Call->FindPin(TEXT("ChoiceId"));
    auto* Start = Event->FindPin(UEdGraphSchema_K2::PN_Then);
    auto* Execute = Call->FindPin(UEdGraphSchema_K2::PN_Execute);
    if (!Id || !Start || !Execute) return false;
    Graph->GetSchema()->TrySetDefaultValue(*Id, TEXT("light"));
    if (!TestTrue(TEXT("Execution wire"), Graph->GetSchema()->TryCreateConnection(Start, Execute))) return false;
    FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
    FKismetEditorUtilities::CompileBlueprint(BP);
    if (!TestTrue(TEXT("Blueprint compiled"), BP->Status == BS_UpToDate && BP->GeneratedClass)) return false;
    auto* Player = NewObject<UPlotemaComponent>(GetTransientPackage(), BP->GeneratedClass);
    auto* Second = NewObject<UPlotemaComponent>();
    Player->bReloadInEditor = true;
    for (auto* Instance : { Player, Second })
    {
        if (!Instance->OpenStory(Story))
        {
            AddError(FString::Printf(TEXT("Open %s (%d bytes) failed with %s. %s"), *Instance->GetName(),
                Story->GetBytes().Num(), *Instance->LastError.Code, *Instance->LastError.Message));
            return false;
        }
    }
    auto& Frame = Player->Current;
    if (!TestTrue(TEXT("Opening cast and choices"), Frame.SceneId == TEXT("quay") && Frame.Lines.Num() == 2 &&
        Frame.Characters.Num() == 2 && Frame.Choices.Num() == 2 && Frame.Variables.Num() == 3)) return false;
    TestTrue(TEXT("Choice conditions"), Frame.Choices[0].bEnabled && !Frame.Choices[1].bEnabled);
    TestTrue(TEXT("Voice timing and listener"), Frame.Lines[1].StartMs == 900 && Frame.Lines[1].DurationMs == 2000 &&
        Frame.Lines[1].Listener == TEXT("ren") && Frame.Lines[1].Speaker == TEXT("jo"));
    TArray<uint8> Before, After;
    TestTrue(TEXT("Initial save"), Player->SavePosition(Before));
    FPlotemaTurn Turn;
    Turn.bSetLocale = true;
    Turn.Locale = TEXT("fr");
    Turn.Variables.Add({ TEXT("charge"), 0 });
    Turn.ChoiceId = TEXT("light");
    TestTrue(TEXT("Reject unavailable turn"), !Player->ApplyTurn(Turn) && Player->LastError.Code == TEXT("unavailable"));
    TestTrue(TEXT("Byte exact rollback"), Player->SavePosition(After) && Before == After);
    Turn.Variables.Add({ TEXT("charge"), 5 });
    TestTrue(TEXT("Reject duplicate writes"), !Player->ApplyTurn(Turn) && Player->LastError.Code == TEXT("invalid"));
    Turn.Variables.RemoveAt(0);
    Turn.ChoiceId.Reset();
    Turn.Flags.Add({ TEXT("ready"), false });
    if (!TestTrue(TEXT("Game state"), Player->ApplyTurn(Turn))) return false;
    auto* Light = Player->FindFunction(TEXT("LightLantern"));
    if (!TestNotNull(TEXT("Compiled event"), Light)) return false;
    Player->ProcessEvent(Light, nullptr);
    TestTrue(TEXT("Blueprint applied one effect"), Frame.Variables[0].Value == 4 &&
        Frame.Choices[1].bEnabled && Frame.Flags.Contains(TEXT("ready")));
    TestTrue(TEXT("French text and fallback"), Frame.Lines[0].bFallback && !Frame.Lines[1].bFallback &&
        Frame.Lines[1].Text == TEXT("Tu vois l’autre rive ?"));
    TestTrue(TEXT("Independent players"), Second->Current.Flags.IsEmpty());
    TestTrue(TEXT("Save and restore"), Player->SavePosition(Before) && Second->ResumePosition(Before));
    TestTrue(TEXT("End branch"), Second->Choose(TEXT("cross")) && Second->Current.Status == TEXT("ending") &&
        Second->Current.Lines[0].Text == TEXT("Juste à temps."));
    const FString Other = Source.Replace(TEXT("\"ferry\""), TEXT("\"Ferry\""), ESearchCase::CaseSensitive);
    FTCHARToUTF8 Utf8(*Other);
    TArray<uint8> Bytes(reinterpret_cast<const uint8*>(Utf8.Get()), Utf8.Length());
    FPlotemaError Error;
    const FString Original = Story->Fingerprint;
    TestTrue(TEXT("Case-sensitive project identity"), !Story->Import(MoveTemp(Bytes), Path, Error) &&
        Error.Code == TEXT("wrongPackage") && Story->Fingerprint == Original);
    const FString Revised = Source.Replace(TEXT("\"revision\": 4"), TEXT("\"revision\": 5"))
        .Replace(TEXT("Tu vois l’autre rive ?"), TEXT("Lumière 東京"));
    if (!TestTrue(TEXT("Reimport"), Write(Revised) && Factory->Reimport(Story) == EReimportResult::Succeeded)) return false;
    TestTrue(TEXT("Only opted-in player follows revision"), Frame.Revision == 5 && Second->Current.Revision == 4);
    TestTrue(TEXT("Migration preserves effects"), Frame.Variables[0].Value == 4 && Frame.Lines[1].Text == TEXT("Lumière 東京"));
    TestTrue(TEXT("Old checkpoint requires original export"), !Player->ResumePosition(Before) &&
        Player->LastError.Code == TEXT("wrongPackage"));
    TArray<uint8> Update, Exported, UpdatedSave;
    if (!TestTrue(TEXT("Packaged update"), FFileHelper::LoadFileToArray(Update,
        *(Plugin->GetBaseDir() / TEXT("Samples/Ferry.plotemaupdate"))))) return false;
    TestTrue(TEXT("Failed update keeps bound asset"), !Second->ApplyStoryUpdate({}) &&
        Second->ActiveStory == Story && Second->Current.Revision == 4);
    if (!TestTrue(TEXT("Update preserves route"), Second->ResumePosition(Before) &&
        Second->ApplyStoryUpdate(Update) && Second->Current.Revision == 5 &&
        Second->Current.Lines[1].Text == TEXT("Lumière 東京") && Second->Current.Variables[0].Value == 4 &&
        !Second->ActiveStory)) return false;
    TestTrue(TEXT("Reject patch replay"), !Second->ApplyStoryUpdate(Update) &&
        Second->LastError.Code == TEXT("wrongPackage"));
    TestTrue(TEXT("Updated bytes match reimport"), Second->ExportStory(Exported) &&
        Exported == Story->GetBytes() && Second->SavePosition(UpdatedSave));
    Second->CloseStory();
    TestTrue(TEXT("Fresh session with updated checkpoint"), Second->OpenStoryBytes(Exported) &&
        Second->ResumePosition(UpdatedSave) && Second->Current.Revision == 5);
    TestTrue(TEXT("Current checkpoint"), Player->SavePosition(After) && Second->OpenStory(Story) &&
        Second->ResumePosition(After) && Second->Choose(TEXT("cross")));
    TArray<FPlotemaJournalEntry> Journal;
    TestTrue(TEXT("Empty journal"), Player->ReadJournal(Journal) && Journal.IsEmpty());
    TestTrue(TEXT("Restart"), Player->RestartStory() && Player->Current.Flags.IsEmpty());
    Player->CloseStory();
    TestTrue(TEXT("Closed player"), !Player->Choose(TEXT("light")) && Player->LastError.Code == TEXT("closed"));
    return true;
}
#endif
