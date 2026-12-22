; 32-bit (i686) import overrides for win7_compat_shim.c.
;
; A 32-bit program reaches a Windows function through a pointer named __imp__Name@N,
; where N is the size of its arguments. C cannot declare that name (the C file's
; __imp_Name becomes ___imp_Name on x86), so the pointers are defined here and aimed
; at the same Shim_ functions. Keep this list in step with the C file:
; scripts/win7-x86-shim.test.cjs checks it.
.386
.model flat
option casemap:none

EXTERN _Shim_PackageIdFromFullName@16:PROC
EXTERN _Shim_GetPackageFamilyName@12:PROC
EXTERN _Shim_GetPackageFullName@12:PROC
EXTERN _Shim_GetCurrentPackageFamilyName@8:PROC
EXTERN _Shim_GetCurrentPackageFullName@8:PROC
EXTERN _Shim_GetPackagePathByFullName@12:PROC
EXTERN _Shim_GetSystemTimePreciseAsFileTime@4:PROC
EXTERN _Shim_SetThreadDescription@8:PROC
EXTERN _Shim_WaitOnAddress@16:PROC
EXTERN _Shim_WakeByAddressSingle@4:PROC
EXTERN _Shim_WakeByAddressAll@4:PROC
EXTERN _Shim_CreateFile2@20:PROC
EXTERN _Shim_VirtualAlloc2@28:PROC
EXTERN _Shim_MapViewOfFile3@40:PROC
EXTERN _Shim_GetDpiForWindow@4:PROC
EXTERN _Shim_SetProcessDpiAwarenessContext@4:PROC
EXTERN _Shim_ProcessPrng@8:PROC
EXTERN _Shim_EventSetInformation@20:PROC

PUBLIC __imp__PackageIdFromFullName@16
PUBLIC __imp__GetPackageFamilyName@12
PUBLIC __imp__GetPackageFullName@12
PUBLIC __imp__GetCurrentPackageFamilyName@8
PUBLIC __imp__GetCurrentPackageFullName@8
PUBLIC __imp__GetPackagePathByFullName@12
PUBLIC __imp__GetSystemTimePreciseAsFileTime@4
PUBLIC __imp__SetThreadDescription@8
PUBLIC __imp__WaitOnAddress@16
PUBLIC __imp__WakeByAddressSingle@4
PUBLIC __imp__WakeByAddressAll@4
PUBLIC __imp__CreateFile2@20
PUBLIC __imp__VirtualAlloc2@28
PUBLIC __imp__MapViewOfFile3@40
PUBLIC __imp__GetDpiForWindow@4
PUBLIC __imp__SetProcessDpiAwarenessContext@4
PUBLIC __imp__ProcessPrng@8
PUBLIC __imp__EventSetInformation@20

.data
__imp__PackageIdFromFullName@16 DD OFFSET _Shim_PackageIdFromFullName@16
__imp__GetPackageFamilyName@12 DD OFFSET _Shim_GetPackageFamilyName@12
__imp__GetPackageFullName@12 DD OFFSET _Shim_GetPackageFullName@12
__imp__GetCurrentPackageFamilyName@8 DD OFFSET _Shim_GetCurrentPackageFamilyName@8
__imp__GetCurrentPackageFullName@8 DD OFFSET _Shim_GetCurrentPackageFullName@8
__imp__GetPackagePathByFullName@12 DD OFFSET _Shim_GetPackagePathByFullName@12
__imp__GetSystemTimePreciseAsFileTime@4 DD OFFSET _Shim_GetSystemTimePreciseAsFileTime@4
__imp__SetThreadDescription@8 DD OFFSET _Shim_SetThreadDescription@8
__imp__WaitOnAddress@16 DD OFFSET _Shim_WaitOnAddress@16
__imp__WakeByAddressSingle@4 DD OFFSET _Shim_WakeByAddressSingle@4
__imp__WakeByAddressAll@4 DD OFFSET _Shim_WakeByAddressAll@4
__imp__CreateFile2@20 DD OFFSET _Shim_CreateFile2@20
__imp__VirtualAlloc2@28 DD OFFSET _Shim_VirtualAlloc2@28
__imp__MapViewOfFile3@40 DD OFFSET _Shim_MapViewOfFile3@40
__imp__GetDpiForWindow@4 DD OFFSET _Shim_GetDpiForWindow@4
__imp__SetProcessDpiAwarenessContext@4 DD OFFSET _Shim_SetProcessDpiAwarenessContext@4
__imp__ProcessPrng@8 DD OFFSET _Shim_ProcessPrng@8
__imp__EventSetInformation@20 DD OFFSET _Shim_EventSetInformation@20

END
