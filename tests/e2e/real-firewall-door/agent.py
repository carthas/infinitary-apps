# Stands in for a desktop's password prompt: writes down each time polkit asks the person, and dismisses it.
import os, sys, dbus, dbus.service, dbus.mainloop.glib
from gi.repository import GLib
dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
class Cancelled(dbus.DBusException):
    _dbus_error_name = "org.freedesktop.PolicyKit1.Error.Cancelled"
class Agent(dbus.service.Object):
    @dbus.service.method("org.freedesktop.PolicyKit1.AuthenticationAgent", in_signature="sssa{ss}sa(sa{sv})", out_signature="")
    def BeginAuthentication(self, action, message, icon, details, cookie, identities):
        open("/tmp/prompts.log", "a").write(f"{action}: {message}\n")
        raise Cancelled("dismissed")
    @dbus.service.method("org.freedesktop.PolicyKit1.AuthenticationAgent", in_signature="s", out_signature="")
    def CancelAuthentication(self, cookie): pass
bus = dbus.SystemBus()
Agent(bus, "/inf/Agent")
auth = dbus.Interface(bus.get_object("org.freedesktop.PolicyKit1", "/org/freedesktop/PolicyKit1/Authority"), "org.freedesktop.PolicyKit1.Authority")
auth.RegisterAuthenticationAgent(("unix-session", {"session-id": dbus.String(sys.argv[1], variant_level=1)}), "en_US.UTF-8", "/inf/Agent")
open("/tmp/agent.ready", "w").write("ready")
GLib.MainLoop().run()
