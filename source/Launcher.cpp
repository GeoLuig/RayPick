#define UNICODE
#define _UNICODE
#include <windows.h>
#include <string>
#include <vector>

int WINAPI wWinMain(HINSTANCE,HINSTANCE,PWSTR arguments,int){
    std::vector<wchar_t> buffer(32768);
    DWORD size=GetModuleFileNameW(nullptr,buffer.data(),(DWORD)buffer.size());
    if(!size||size>=buffer.size())return 1;
    std::wstring executable(buffer.data(),size);
    std::wstring directory=executable.substr(0,executable.find_last_of(L"\\"));
    std::wstring python=directory+L"\\runtime\\python\\python.exe";
    std::wstring script=directory+L"\\launch.py";
    if(GetFileAttributesW(python.c_str())==INVALID_FILE_ATTRIBUTES || GetFileAttributesW(script.c_str())==INVALID_FILE_ATTRIBUTES){
        MessageBoxW(nullptr,L"Extract the complete ZIP into a writable folder, then start this executable.",L"RayPick",MB_OK|MB_ICONERROR);return 2;
    }
    std::wstring logFolder=directory+L"\\logs";CreateDirectoryW(logFolder.c_str(),nullptr);
    SECURITY_ATTRIBUTES security{sizeof(SECURITY_ATTRIBUTES),nullptr,TRUE};
    HANDLE log=CreateFileW((logFolder+L"\\launcher.log").c_str(),FILE_APPEND_DATA,FILE_SHARE_READ|FILE_SHARE_WRITE,&security,OPEN_ALWAYS,FILE_ATTRIBUTE_NORMAL,nullptr);
    std::wstring command=L"\""+python+L"\" -B \""+script+L"\"";
    if(arguments&&*arguments){command+=L" ";command+=arguments;}
    STARTUPINFOW startup{};startup.cb=sizeof(startup);startup.dwFlags=STARTF_USESHOWWINDOW;startup.wShowWindow=SW_HIDE;
    if(log!=INVALID_HANDLE_VALUE){startup.dwFlags|=STARTF_USESTDHANDLES;startup.hStdOutput=log;startup.hStdError=log;startup.hStdInput=GetStdHandle(STD_INPUT_HANDLE);}
    PROCESS_INFORMATION process{};
    BOOL ok=CreateProcessW(nullptr,command.data(),nullptr,nullptr,TRUE,CREATE_NO_WINDOW,nullptr,directory.c_str(),&startup,&process);
    if(log!=INVALID_HANDLE_VALUE)CloseHandle(log);
    if(!ok){MessageBoxW(nullptr,L"RayPick could not start. Check that the full ZIP was extracted.",L"RayPick",MB_OK|MB_ICONERROR);return 3;}
    CloseHandle(process.hThread);WaitForSingleObject(process.hProcess,INFINITE);
    DWORD code=0;GetExitCodeProcess(process.hProcess,&code);CloseHandle(process.hProcess);
    if(code && !(arguments && std::wstring(arguments)==L"--native-campaign"))MessageBoxW(nullptr,L"RayPick stopped because of an error. Start it again: Project > Resume last project brings the measurements back. Details: logs/launcher.log.",L"RayPick",MB_OK|MB_ICONERROR);
    return (int)code;
}


