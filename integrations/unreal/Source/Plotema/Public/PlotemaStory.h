#pragma once

#include "CoreMinimal.h"
#include "Engine/DataAsset.h"
#include "PlotemaTypes.h"
#include "PlotemaStory.generated.h"

class UAssetImportData;

/** An immutable export. Each playing component owns separate game state. */
UCLASS(BlueprintType)
class PLOTEMA_API UPlotemaStory : public UDataAsset
{
    GENERATED_BODY()

public:
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, AssetRegistrySearchable, Category="Story")
    FString Title;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, AssetRegistrySearchable, Category="Story")
    FString ProjectId;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, AssetRegistrySearchable, Category="Story")
    int64 Revision = 0;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category="Story")
    FString Fingerprint;

    const TArray<uint8>& GetBytes() const { return Data; }

#if WITH_EDITORONLY_DATA
    UPROPERTY(VisibleAnywhere, Instanced, Category="Import")
    TObjectPtr<UAssetImportData> AssetImportData;
#endif

#if WITH_EDITOR
    DECLARE_MULTICAST_DELEGATE_OneParam(FReimported, UPlotemaStory*);
    FReimported Reimported;
    bool Import(TArray<uint8> Bytes, const FString& SourcePath, FPlotemaError& Error);
    virtual void GetAssetRegistryTags(FAssetRegistryTagsContext Context) const override;
#endif

private:
    UPROPERTY()
    TArray<uint8> Data;
};
