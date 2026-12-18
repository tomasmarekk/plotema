#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "PlotemaTypes.h"
#include "PlotemaComponent.generated.h"

class UPlotemaStory;
class FPlotemaSession;

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FPlotemaFrameEvent, const FPlotemaFrame&, Frame);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FPlotemaErrorEvent, const FPlotemaError&, Error);

/** One narrative session. Call from the game thread. */
UCLASS(BlueprintType, Blueprintable, ClassGroup=(Plotema), meta=(BlueprintSpawnableComponent))
class PLOTEMA_API UPlotemaComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    TObjectPtr<UPlotemaStory> InitialStory;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    bool bOpenOnBeginPlay = true;

    /** Apply compatible Content Browser reimports to this running session. */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    bool bReloadInEditor = false;

    UPROPERTY(BlueprintReadOnly, Transient, Category="Plotema")
    TObjectPtr<UPlotemaStory> ActiveStory;

    UPROPERTY(BlueprintReadOnly, Transient, Category="Plotema")
    FPlotemaFrame Current;

    UPROPERTY(BlueprintReadOnly, Transient, Category="Plotema")
    FPlotemaError LastError;

    UPROPERTY(BlueprintAssignable, Category="Plotema")
    FPlotemaFrameEvent OnFrameChanged;

    UPROPERTY(BlueprintAssignable, Category="Plotema")
    FPlotemaErrorEvent OnRejected;

    /** Start a new session. A rejected replacement leaves the previous player intact. */
    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool OpenStory(UPlotemaStory* Story);

    /** Open the exact bytes previously returned by Export Story. */
    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool OpenStoryBytes(const TArray<uint8>& Bytes);

    /** Verify the update, migrate the active position and detach from the original asset. */
    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool ApplyStoryUpdate(const TArray<uint8>& Update);

    /** Persist this export alongside a checkpoint from the same revision. */
    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool ExportStory(TArray<uint8>& Bytes);

    /** Keep the route and game state when upgrading to a compatible export. */
    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool ReloadStory(UPlotemaStory* Story);

    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool Choose(const FString& ChoiceId);

    /** Apply variable and flag changes before the optional choice, all in one transaction. */
    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool ApplyTurn(const FPlotemaTurn& Turn);

    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool SetStoryLocale(const FString& Locale);

    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool RestartStory(const FString& SceneId = TEXT(""));

    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool SavePosition(TArray<uint8>& Checkpoint);

    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool ResumePosition(const TArray<uint8>& Checkpoint);

    UFUNCTION(BlueprintCallable, Category="Plotema")
    bool ReadJournal(TArray<FPlotemaJournalEntry>& Entries, int32 Skip = 0);

    UFUNCTION(BlueprintCallable, Category="Plotema")
    void CloseStory();

protected:
    virtual void BeginPlay() override;
    virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

private:
    TSharedPtr<FPlotemaSession> Session;
    bool Transition(uint32 Command, const TArray<uint8>& Payload, UPlotemaStory* Story = nullptr);
    bool Reject(FPlotemaError Error);
    void Bind(UPlotemaStory* Story);
#if WITH_EDITOR
    void HandleReimport(UPlotemaStory* Story);
#endif
};
