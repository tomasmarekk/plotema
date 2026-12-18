#include "PlotemaComponent.h"
#include "PlotemaStory.h"
#include "PlotemaSession.h"

void UPlotemaComponent::BeginPlay()
{
    Super::BeginPlay();
    if (bOpenOnBeginPlay && InitialStory && !Session) OpenStory(InitialStory);
}

void UPlotemaComponent::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
    CloseStory();
    Super::EndPlay(EndPlayReason);
}

void UPlotemaComponent::Bind(UPlotemaStory* Story)
{
#if WITH_EDITOR
    if (ActiveStory) ActiveStory->Reimported.RemoveAll(this);
    if (Story) Story->Reimported.AddUObject(this, &UPlotemaComponent::HandleReimport);
#endif
    ActiveStory = Story;
}

#if WITH_EDITOR
void UPlotemaComponent::HandleReimport(UPlotemaStory* Story)
{
    if (bReloadInEditor && Story == ActiveStory) ReloadStory(Story);
}
#endif

void UPlotemaComponent::CloseStory()
{
    Bind(nullptr);
    Session.Reset();
    Current = {};
    LastError = {};
}

bool UPlotemaComponent::Reject(FPlotemaError Error)
{
    if (Session && !Session->IsValid()) CloseStory();
    LastError = Error;
    OnRejected.Broadcast(Error);
    return false;
}

bool UPlotemaComponent::Transition(uint32 Command, const TArray<uint8>& Payload, UPlotemaStory* Story)
{
    auto Next = Command == PLOTEMA_OPEN ? MakeShared<FPlotemaSession>() : Session;
    if (!Next) return Reject({ TEXT("closed"), TEXT("Open a story first.") });
    FPlotemaFrame Frame;
    if (!Next->Transition(Command, Payload, Frame)) return Reject(Next->Error);
    Session = Next;
    if (Command == PLOTEMA_OPEN || Command == PLOTEMA_UPDATE || Command == PLOTEMA_REIMPORT)
        Bind(Story);
    Current = MoveTemp(Frame);
    LastError = {};
    // Listeners may advance or close the component. Keep the broadcast frame stable.
    if (OnFrameChanged.IsBound())
    {
        const FPlotemaFrame Snapshot = Current;
        OnFrameChanged.Broadcast(Snapshot);
    }
    return true;
}

bool UPlotemaComponent::OpenStory(UPlotemaStory* Story)
{
    if (!Story) return Reject({ TEXT("missingStory"), TEXT("Choose a story asset.") });
    return Transition(PLOTEMA_OPEN, Story->GetBytes(), Story);
}

bool UPlotemaComponent::OpenStoryBytes(const TArray<uint8>& Bytes)
{
    return Transition(PLOTEMA_OPEN, Bytes);
}

bool UPlotemaComponent::ApplyStoryUpdate(const TArray<uint8>& Update)
{
    return Transition(PLOTEMA_UPDATE, Update);
}

bool UPlotemaComponent::ExportStory(TArray<uint8>& Bytes)
{
    if (!Session) return Reject({ TEXT("closed"), TEXT("Open a story first.") });
    if (!Session->ReadBytes(PLOTEMA_PACKAGE, Bytes)) return Reject(Session->Error);
    LastError = {};
    return true;
}

bool UPlotemaComponent::ReloadStory(UPlotemaStory* Story)
{
    if (!Story) return Reject({ TEXT("missingStory"), TEXT("Choose a story asset.") });
    return Transition(PLOTEMA_REIMPORT, Story->GetBytes(), Story);
}

bool UPlotemaComponent::Choose(const FString& ChoiceId)
{
    if (ChoiceId.IsEmpty()) return Reject({ TEXT("unknownChoice"), TEXT("Choose a valid ID.") });
    FPlotemaTurn Turn;
    Turn.ChoiceId = ChoiceId;
    return ApplyTurn(Turn);
}

bool UPlotemaComponent::SetStoryLocale(const FString& Locale)
{
    FPlotemaTurn Turn;
    Turn.bSetLocale = true;
    Turn.Locale = Locale;
    return ApplyTurn(Turn);
}

bool UPlotemaComponent::ApplyTurn(const FPlotemaTurn& Turn)
{
    return Transition(PLOTEMA_STEP, FPlotemaSession::Encode(Turn));
}

bool UPlotemaComponent::RestartStory(const FString& SceneId)
{
    return Transition(PLOTEMA_RESTART, FPlotemaSession::Encode(SceneId));
}

bool UPlotemaComponent::SavePosition(TArray<uint8>& Checkpoint)
{
    if (!Session) return Reject({ TEXT("closed"), TEXT("Open a story first.") });
    if (!Session->ReadBytes(PLOTEMA_SAVE, Checkpoint)) return Reject(Session->Error);
    LastError = {};
    return true;
}

bool UPlotemaComponent::ResumePosition(const TArray<uint8>& Checkpoint)
{
    return Transition(PLOTEMA_RESUME, Checkpoint);
}

bool UPlotemaComponent::ReadJournal(TArray<FPlotemaJournalEntry>& Entries, int32 Skip)
{
    if (!Session) return Reject({ TEXT("closed"), TEXT("Open a story first.") });
    if (Skip < 0) return Reject({ TEXT("invalid"), TEXT("The journal offset cannot be negative.") });
    if (!Session->Journal(Skip, Entries)) return Reject(Session->Error);
    LastError = {};
    return true;
}
