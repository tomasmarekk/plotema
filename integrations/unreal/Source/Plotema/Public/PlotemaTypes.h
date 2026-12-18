#pragma once

#include "CoreMinimal.h"
#include "PlotemaTypes.generated.h"

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaAudio
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Hash;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Mime;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int64 OffsetMs = 0;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaLine
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Id;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Kind;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Text;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    bool bFallback = false;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Speaker;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Listener;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int64 StartMs = 0;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int64 DurationMs = 0;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FPlotemaAudio Audio;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaCharacter
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Id;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Name;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaChoice
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Id;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Text;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Target;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    bool bEnabled = false;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    bool bFallback = false;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaVariable
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Id;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Name;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Kind;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int32 Value = 0;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int32 Min = 0;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int32 Max = 0;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FString> Options;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaJournalEntry
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString ObjectiveId;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString StageId;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Outcome;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Title;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Text;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int32 Step = 0;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaFrame
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString ProjectId;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    int64 Revision = 0;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Fingerprint;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Title;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString SceneId;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString SceneTitle;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Status;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Locale;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FPlotemaLine> Lines;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FPlotemaCharacter> Characters;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FPlotemaChoice> Choices;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FPlotemaVariable> Variables;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FString> Flags;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    TArray<FString> Taken;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaVariableWrite
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    FString Id;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    int32 Value = 0;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaFlagWrite
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    FString Id;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    bool bValue = false;
};

/** Arrays preserve case-sensitive IDs and let the player reject duplicate writes. */
USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaTurn
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    TArray<FPlotemaVariableWrite> Variables;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    TArray<FPlotemaFlagWrite> Flags;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    bool bSetLocale = false;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    FString Locale;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="Plotema")
    FString ChoiceId;
};

USTRUCT(BlueprintType)
struct PLOTEMA_API FPlotemaError
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Code;

    UPROPERTY(BlueprintReadOnly, Category="Plotema")
    FString Message;
};
