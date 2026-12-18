#pragma once

#include "CoreMinimal.h"
#include "PlotemaTypes.h"
#include "plotema.h"

class FJsonObject;
struct FPlotemaLibrary;

class FPlotemaSession
{
public:
    FPlotemaSession();
    ~FPlotemaSession();
    FPlotemaSession(const FPlotemaSession&) = delete;
    FPlotemaSession& operator=(const FPlotemaSession&) = delete;

    bool Transition(uint32 Command, const TArray<uint8>& Input, FPlotemaFrame& Frame);
    bool ReadBytes(uint32 Command, TArray<uint8>& Bytes);
    bool Journal(int32 Skip, TArray<FPlotemaJournalEntry>& Entries);
    FPlotemaError Error;
    bool IsValid() const { return Handle != nullptr; }
    static TArray<uint8> Encode(const FString& Text);
    static TArray<uint8> Encode(const FPlotemaTurn& Turn);

private:
    TSharedPtr<FPlotemaLibrary> Library;
    plotema_handle* Handle = nullptr;
    TSharedPtr<FJsonObject> Call(uint32 Command, const TArray<uint8>& Input);
    bool InvalidReply();
};
