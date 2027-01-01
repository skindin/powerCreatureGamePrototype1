using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace desktop_app
{
    internal static class AppAudioVolumeController
    {
        private const int CLSCTX_ALL = 23;
        private static readonly Guid IID_IAudioSessionManager2 = new("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

        public static int ApplyVolumeToProcesses(HashSet<uint> targetPids, float level01, bool muted)
        {
            if (targetPids == null || targetPids.Count == 0)
            {
                return 0;
            }

            float clampedLevel = Math.Clamp(level01, 0f, 1f);
            Guid emptyContext = Guid.Empty;
            int updatedCount = 0;

            IMMDeviceEnumerator? enumerator = null;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                ERole[] roles = { ERole.eMultimedia, ERole.eConsole };
                var seenDeviceIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                foreach (ERole role in roles)
                {
                    IMMDevice? device = null;
                    IAudioSessionManager2? sessionManager = null;
                    IAudioSessionEnumerator? sessionEnum = null;

                    try
                    {
                        int hr = enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, role, out device);
                        if (hr != 0 || device == null)
                        {
                            continue;
                        }

                        if (device.GetId(out string deviceId) == 0 && !string.IsNullOrEmpty(deviceId))
                        {
                            if (!seenDeviceIds.Add(deviceId))
                            {
                                continue;
                            }
                        }

                        Guid iid = IID_IAudioSessionManager2;
                        hr = device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out object managerObj);
                        if (hr != 0 || managerObj is not IAudioSessionManager2 mgr)
                        {
                            if (managerObj != null && Marshal.IsComObject(managerObj))
                            {
                                Marshal.ReleaseComObject(managerObj);
                            }
                            continue;
                        }

                        sessionManager = mgr;
                        hr = sessionManager.GetSessionEnumerator(out sessionEnum);
                        if (hr != 0 || sessionEnum == null)
                        {
                            continue;
                        }

                        if (sessionEnum.GetCount(out int count) != 0 || count <= 0)
                        {
                            continue;
                        }

                        for (int i = 0; i < count; i++)
                        {
                            IAudioSessionControl? session = null;
                            try
                            {
                                if (sessionEnum.GetSession(i, out session) != 0 || session == null)
                                {
                                    continue;
                                }

                                if (session is not IAudioSessionControl2 session2)
                                {
                                    continue;
                                }

                                if (session2.GetProcessId(out uint pid) != 0 || !targetPids.Contains(pid))
                                {
                                    continue;
                                }

                                if (session is ISimpleAudioVolume simpleVolume)
                                {
                                    simpleVolume.SetMasterVolume(clampedLevel, ref emptyContext);
                                    simpleVolume.SetMute(muted, ref emptyContext);
                                    updatedCount++;
                                }
                            }
                            catch (COMException)
                            {
                                // Ignore transient sessions closing mid-enumeration.
                            }
                            catch (InvalidCastException)
                            {
                                // Ignore sessions that do not expose expected interfaces.
                            }
                            finally
                            {
                                ReleaseCom(session);
                            }
                        }
                    }
                    catch (COMException)
                    {
                        // Ignore disconnected or unavailable default audio endpoints.
                    }
                    finally
                    {
                        ReleaseCom(sessionEnum);
                        ReleaseCom(sessionManager);
                        ReleaseCom(device);
                    }
                }
            }
            catch (COMException)
            {
                // Audio subsystem unavailable.
            }
            catch (UnauthorizedAccessException)
            {
                // Restricted environment.
            }
            finally
            {
                ReleaseCom(enumerator);
            }

            return updatedCount;
        }

        private static void ReleaseCom(object? obj)
        {
            if (obj != null && Marshal.IsComObject(obj))
            {
                try
                {
                    Marshal.ReleaseComObject(obj);
                }
                catch
                {
                    // Ignore release errors during cleanup.
                }
            }
        }

        private enum EDataFlow
        {
            eRender = 0,
            eCapture = 1,
            eAll = 2
        }

        private enum ERole
        {
            eConsole = 0,
            eMultimedia = 1,
            eCommunications = 2
        }

        [ComImport]
        [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class MMDeviceEnumeratorComObject
        {
        }

        [ComImport]
        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            [PreserveSig]
            int EnumAudioEndpoints(EDataFlow dataFlow, uint dwStateMask, out IntPtr ppDevices);

            [PreserveSig]
            int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppEndpoint);
        }

        [ComImport]
        [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            [PreserveSig]
            int Activate(
                ref Guid iid,
                int dwClsCtx,
                IntPtr pActivationParams,
                [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);

            [PreserveSig]
            int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);

            [PreserveSig]
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        }

        [ComImport]
        [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionManager2
        {
            [PreserveSig]
            int GetAudioSessionControl(ref Guid audioSessionGuid, uint streamFlags, out IntPtr sessionControl);

            [PreserveSig]
            int GetSimpleAudioVolume(ref Guid audioSessionGuid, uint streamFlags, out IntPtr audioVolume);

            [PreserveSig]
            int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
        }

        [ComImport]
        [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionEnumerator
        {
            [PreserveSig]
            int GetCount(out int sessionCount);

            [PreserveSig]
            int GetSession(int sessionCount, out IAudioSessionControl session);
        }

        [ComImport]
        [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionControl
        {
            [PreserveSig]
            int GetState(out int pRetVal);

            [PreserveSig]
            int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);

            [PreserveSig]
            int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);

            [PreserveSig]
            int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);

            [PreserveSig]
            int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);

            [PreserveSig]
            int GetGroupingParam(out Guid pRetVal);

            [PreserveSig]
            int SetGroupingParam(ref Guid overrideValue, ref Guid eventContext);

            [PreserveSig]
            int RegisterAudioSessionNotification(IntPtr newNotifications);

            [PreserveSig]
            int UnregisterAudioSessionNotification(IntPtr newNotifications);
        }

        [ComImport]
        [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionControl2
        {
            // IAudioSessionControl methods (must match vtable order exactly)
            [PreserveSig]
            int GetState(out int pRetVal);

            [PreserveSig]
            int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);

            [PreserveSig]
            int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);

            [PreserveSig]
            int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);

            [PreserveSig]
            int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);

            [PreserveSig]
            int GetGroupingParam(out Guid pRetVal);

            [PreserveSig]
            int SetGroupingParam(ref Guid overrideValue, ref Guid eventContext);

            [PreserveSig]
            int RegisterAudioSessionNotification(IntPtr newNotifications);

            [PreserveSig]
            int UnregisterAudioSessionNotification(IntPtr newNotifications);

            // IAudioSessionControl2 methods
            [PreserveSig]
            int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);

            [PreserveSig]
            int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);

            [PreserveSig]
            int GetProcessId(out uint pRetVal);

            [PreserveSig]
            int IsSystemSoundsSession();

            [PreserveSig]
            int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
        }

        [ComImport]
        [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ISimpleAudioVolume
        {
            [PreserveSig]
            int SetMasterVolume(float fLevel, ref Guid eventContext);

            [PreserveSig]
            int GetMasterVolume(out float pfLevel);

            [PreserveSig]
            int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid eventContext);

            [PreserveSig]
            int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
        }
    }
}
