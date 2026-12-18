#include "PlotemaSession.h"
#include "HAL/PlatformProcess.h"
#include "Misc/Paths.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonWriter.h"
#include "Dom/JsonObject.h"
#include "Interfaces/IPluginManager.h"
#include "JsonObjectConverter.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonSerializer.h"

// Keep the library mapped until the last handle releases its Rust allocation.
struct FPlotemaLibrary
{
    void* Dll = nullptr;
    decltype(&plotema_create) Create = nullptr;
    decltype(&plotema_destroy) Destroy = nullptr;
    decltype(&plotema_call) Call = nullptr;

    FPlotemaLibrary()
    {
        const auto Plugin = IPluginManager::Get().FindPlugin(TEXT("Plotema"));
        if (!Plugin) return;
        const FString Path = FPaths::ConvertRelativePathToFull(Plugin->GetBaseDir() / TEXT(PLOTEMA_LIBRARY_PATH));
        Dll = FPlatformProcess::GetDllHandle(*Path);
        if (!Dll) return;
        auto Version = reinterpret_cast<decltype(&plotema_abi)>(FPlatformProcess::GetDllExport(Dll, TEXT("plotema_abi")));
        if (!Version || Version() != 1) return;
        Create = reinterpret_cast<decltype(Create)>(FPlatformProcess::GetDllExport(Dll, TEXT("plotema_create")));
        Destroy = reinterpret_cast<decltype(Destroy)>(FPlatformProcess::GetDllExport(Dll, TEXT("plotema_destroy")));
        Call = reinterpret_cast<decltype(Call)>(FPlatformProcess::GetDllExport(Dll, TEXT("plotema_call")));
    }

    ~FPlotemaLibrary()
    {
        if (Dll) FPlatformProcess::FreeDllHandle(Dll);
    }
};

class FPlotemaModule : public IModuleInterface
{
public:
    TSharedPtr<FPlotemaLibrary> Library;
    void StartupModule() override { Library = MakeShared<FPlotemaLibrary>(); }
    void ShutdownModule() override { Library.Reset(); }
};

IMPLEMENT_MODULE(FPlotemaModule, Plotema)

FPlotemaSession::FPlotemaSession()
{
    Library = FModuleManager::GetModuleChecked<FPlotemaModule>(TEXT("Plotema")).Library;
    if (Library && Library->Create && Library->Destroy && Library->Call)
        Handle = Library->Create();
}

FPlotemaSession::~FPlotemaSession()
{
    if (Handle) Library->Destroy(Handle);
}

bool FPlotemaSession::InvalidReply()
{
    if (Handle) Library->Destroy(Handle);
    Handle = nullptr;
    Error = { TEXT("transport"), TEXT("Invalid native response. Reopen the story and restore a checkpoint.") };
    return false;
}

TSharedPtr<FJsonObject> FPlotemaSession::Call(uint32 Command, const TArray<uint8>& Input)
{
    if (!Handle)
    {
        Error = { TEXT("library"), TEXT("Plotema ABI 1 is unavailable for this target.") };
        return nullptr;
    }
    if (Input.Num() > 16 * 1024 * 1024)
    {
        Error = { TEXT("inputTooLarge"), TEXT("Plotema inputs are limited to 16 MiB.") };
        return nullptr;
    }
    uint32 Length = 0;
    const uint8* Reply = Library->Call(Handle, Command, Input.GetData(), Input.Num(), &Length);
    if (Reply && Length > 0 && Length < MAX_int32)
    {
        const FUTF8ToTCHAR Text(reinterpret_cast<const ANSICHAR*>(Reply), static_cast<int32>(Length));
        TSharedPtr<FJsonObject> Json;
        bool bAccepted = false;
        if (FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(Text.Length(), Text.Get())), Json)
            && Json && Json->TryGetBoolField(TEXT("ok"), bAccepted))
        {
            if (bAccepted) return Json;
            if (Json->TryGetStringField(TEXT("code"), Error.Code) && Json->TryGetStringField(TEXT("message"), Error.Message))
                return nullptr;
        }
    }
    InvalidReply();
    return nullptr;
}

bool FPlotemaSession::Transition(uint32 Command, const TArray<uint8>& Input, FPlotemaFrame& Frame)
{
    auto Reply = Call(Command, Input);
    if (!Reply) return false;
    const TSharedPtr<FJsonObject>* Value = nullptr;
    if (!Reply->TryGetObjectField(TEXT("frame"), Value)) return InvalidReply();

    // Unreal prefixes reflected booleans with b. The wire format does not.
    for (const TCHAR* Field : { TEXT("lines"), TEXT("choices") })
    {
        const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
        if (!(*Value)->TryGetArrayField(Field, Items)) return InvalidReply();
        for (const auto& Item : *Items)
        {
            const auto& Object = Item->AsObject();
            if (!Object) return InvalidReply();
            Object->SetBoolField(TEXT("bFallback"), Object->GetBoolField(TEXT("fallback")));
            bool bEnabled;
            if (Object->TryGetBoolField(TEXT("enabled"), bEnabled))
                Object->SetBoolField(TEXT("bEnabled"), bEnabled);
        }
    }
    if (!FJsonObjectConverter::JsonObjectToUStruct((*Value).ToSharedRef(), &Frame) ||
        Frame.SceneId.IsEmpty() || Frame.Fingerprint.IsEmpty()) return InvalidReply();
    return true;
}

bool FPlotemaSession::ReadBytes(uint32 Command, TArray<uint8>& Bytes)
{
    auto Reply = Call(Command, {});
    FString Text;
    if (!Reply) return false;
    const TCHAR* Field = Command == PLOTEMA_PACKAGE ? TEXT("package") : TEXT("save");
    if (!Reply->TryGetStringField(Field, Text)) return InvalidReply();
    Bytes = Encode(Text);
    return true;
}

bool FPlotemaSession::Journal(int32 Skip, TArray<FPlotemaJournalEntry>& Entries)
{
    auto Reply = Call(PLOTEMA_JOURNAL, Encode(FString::FromInt(Skip)));
    if (!Reply) return false;
    const TArray<TSharedPtr<FJsonValue>>* Items = nullptr;
    TArray<FPlotemaJournalEntry> Result;
    if (!Reply->TryGetArrayField(TEXT("entries"), Items) ||
        !FJsonObjectConverter::JsonArrayToUStruct(*Items, &Result)) return InvalidReply();
    Entries = MoveTemp(Result);
    return true;
}

TArray<uint8> FPlotemaSession::Encode(const FString& Text)
{
    const FTCHARToUTF8 Bytes(*Text, Text.Len());
    return TArray<uint8>(reinterpret_cast<const uint8*>(Bytes.Get()), Bytes.Length());
}

TArray<uint8> FPlotemaSession::Encode(const FPlotemaTurn& Turn)
{
    FString Text;
    auto Writer = TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text);
    Writer->WriteObjectStart();
    if (Turn.bSetLocale) Writer->WriteValue(TEXT("locale"), Turn.Locale);
    if (!Turn.ChoiceId.IsEmpty()) Writer->WriteValue(TEXT("choice"), Turn.ChoiceId);
    Writer->WriteArrayStart(TEXT("variables"));
    for (const auto& Change : Turn.Variables)
    {
        Writer->WriteObjectStart();
        Writer->WriteValue(TEXT("id"), Change.Id);
        Writer->WriteValue(TEXT("value"), Change.Value);
        Writer->WriteObjectEnd();
    }
    Writer->WriteArrayEnd();
    Writer->WriteArrayStart(TEXT("flags"));
    for (const auto& Change : Turn.Flags)
    {
        Writer->WriteObjectStart();
        Writer->WriteValue(TEXT("id"), Change.Id);
        Writer->WriteValue(TEXT("value"), Change.bValue);
        Writer->WriteObjectEnd();
    }
    Writer->WriteArrayEnd();
    Writer->WriteObjectEnd();
    Writer->Close();
    return Encode(Text);
}
