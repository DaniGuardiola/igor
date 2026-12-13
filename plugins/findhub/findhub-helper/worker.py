"""Isolated adapter for the pinned GoogleFindMyTools client (fetched by igor while connecting into the
folder given in FINDHUB_SOURCE; it isn't shipped with igor). Never log provider output."""
import os, sys, json, pathlib, threading, contextlib, logging, signal, fcntl, tempfile, builtins
os.umask(0o077)
HERE = pathlib.Path(__file__).resolve().parent
SOURCE = pathlib.Path(os.environ.get('FINDHUB_SOURCE') or '.').resolve()
STATE = pathlib.Path(sys.argv[1]).resolve()
MODE = sys.argv[2]
STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
sys.path.insert(0, str(SOURCE))
sys.path.insert(1, str(HERE))  # browser.py (-I leaves the script's folder off sys.path)
OUTPUT = sys.stdout
DRIVERS = []
def cleanup(*_):
    for driver in DRIVERS:
        try: driver.quit()
        except Exception: pass
    raise SystemExit(1)
signal.signal(signal.SIGTERM, cleanup)
signal.signal(signal.SIGALRM, cleanup)
signal.alarm(510 if MODE == 'login' else 80)
logging.disable(logging.CRITICAL)

def run():
    with open(STATE / 'operation.lock', 'a') as lock:
        try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: return {'error': 'Find Hub is busy. Retry after the current operation finishes.'}
        return run_locked()

def run_locked():
    from Auth import token_cache
    cache_lock = threading.RLock()
    secret = STATE / 'credentials.json'
    def read(name):
        with cache_lock:
            if not secret.exists(): return None
            return json.loads(secret.read_text()).get(name)
    def write(name, value):
        with cache_lock:
            data = json.loads(secret.read_text()) if secret.exists() else {}
            data[name] = value
            fd, path = tempfile.mkstemp(dir=STATE, prefix='.credentials-')
            with os.fdopen(fd, 'w') as f: json.dump(data, f)
            os.replace(path, secret)
    token_cache.get_cached_value = read
    token_cache.set_cached_value = write
    token_cache.get_cached_value_or_set = lambda name, gen: cached(name, gen)
    def cached(name, gen):
        value = read(name)
        if value is None:
            value = gen()
            write(name, value)
        return value
    if MODE != 'login' and not all(read(k) for k in ('aas_token', 'owner_key')):
        return {'error': "Find Hub isn't connected."}
    # Replace upstream browser helper entirely: never pkill Chrome or reuse a user profile.
    import types
    chrome = types.ModuleType('chrome_driver')
    def create_driver():
        if MODE != 'login': raise RuntimeError('Reconnect through settings')
        from browser import create_browser
        driver = create_browser(STATE)
        DRIVERS.append(driver)
        return driver
    chrome.create_driver = create_driver
    sys.modules['chrome_driver'] = chrome
    def prompt(_=''):
        if MODE != 'login': raise RuntimeError('Reconnect through settings')
        return ''
    builtins.input = prompt
    import requests
    original = requests.sessions.Session.request
    def request(self, *args, **kwargs):
        kwargs.setdefault('timeout', 25)
        response = original(self, *args, **kwargs)
        response.raise_for_status()
        return response
    requests.sessions.Session.request = request
    if MODE == 'login':
        # first, because everything after it wants to know whose account it is
        from Auth.aas_token_retrieval import get_aas_token
        get_aas_token()
    from NovaApi.ListDevices.nbe_list_devices import request_device_list
    from ProtoDecoders.decoder import parse_device_list_protobuf, get_canonic_ids
    devices = get_canonic_ids(parse_device_list_protobuf(request_device_list()))
    if MODE == 'login':
        from SpotApi.GetEidInfoForE2eeDevices.get_owner_key import get_owner_key
        get_owner_key()
        return {'connected': True, 'deviceCount': len(devices)}
    if MODE == 'list': return {'devices': [{'id': id, 'name': name} for name, id in devices]}
    device_id = sys.argv[3]
    if device_id not in [id for _, id in devices]: return {'error': 'Device is not in this Google account.'}
    from Auth.fcm_receiver import FcmReceiver
    from NovaApi.nova_request import nova_request
    from NovaApi.scopes import NOVA_ACTION_API_SCOPE
    receiver = FcmReceiver()
    try:
        if MODE in ('ring', 'stop'):
            from NovaApi.ExecuteAction.PlaySound.sound_request import create_sound_request
            token = receiver.register_for_location_updates(lambda _: None)
            result = nova_request(NOVA_ACTION_API_SCOPE, create_sound_request(MODE == 'ring', device_id, token))
            if result is None: raise RuntimeError('Request failed')
            return {'status': 'requested', 'action': MODE, 'confirmedAudible': False,
                    'note': 'For Bluetooth tags, an Android device signed into this account must be nearby. Request acceptance does not confirm ringing.'}
        if MODE != 'locate': raise ValueError('Unknown operation')
        from NovaApi.ExecuteAction.nbe_execute_action import create_action_request, serialize_action_request
        from NovaApi.ExecuteAction.LocateTracker import decrypt_locations
        from ProtoDecoders.decoder import parse_device_update_protobuf
        from ProtoDecoders import DeviceUpdate_pb2, Common_pb2
        from NovaApi.util import generate_random_uuid
        event = threading.Event()
        results = []
        request_id = generate_random_uuid()
        def receive(payload):
            update = parse_device_update_protobuf(payload)
            if update.fcmMetadata.requestUuid == request_id:
                results.append(update)
                event.set()
        token = receiver.register_for_location_updates(receive)
        # Not upstream's create_location_request: what that asks for only gets the tag's own old report since December
        # 2026, and none of what phones saw (upstream #127). This is how Google's own page asks: as a phone, with nothing else.
        request = create_action_request(device_id, token, request_uuid=request_id)
        request.requestMetadata.type = DeviceUpdate_pb2.DeviceType.ANDROID_DEVICE
        request.action.locateTracker.SetInParent()
        nova_request(NOVA_ACTION_API_SCOPE, serialize_action_request(request))
        if not event.wait(45): return {'error': 'No location response within 45 seconds. Try again later.'}
        captured = []
        original_wrap = decrypt_locations.WrappedLocation
        def capture(**kwargs):
            result = original_wrap(**kwargs)
            captured.append(result)
            return result
        decrypt_locations.WrappedLocation = capture
        decrypt_locations.decrypt_location_response_locations(results[-1])
        locations = []
        from datetime import datetime, timezone
        for loc in captured:
            item = {'lastSeen': datetime.fromtimestamp(loc.time, timezone.utc).isoformat()}
            if loc.status == Common_pb2.Status.SEMANTIC: item['label'] = loc.name
            else:
                proto = DeviceUpdate_pb2.Location()
                proto.ParseFromString(loc.decrypted_location)
                lat, lon = proto.latitude / 1e7, proto.longitude / 1e7
                if not (-90 <= lat <= 90 and -180 <= lon <= 180): continue
                item.update(latitude=lat, longitude=lon, accuracyMeters=loc.accuracy,
                            mapUrl=decrypt_locations.create_google_maps_link(lat, lon))
            locations.append(item)
        return {'deviceId': device_id, 'locations': sorted(locations, key=lambda x: x['lastSeen'], reverse=True)}
    finally: receiver.stop_listening()

sink = open(os.devnull, 'w')
sys.stdout = sink
sys.stderr = sink
def signed_out(e):
    # what Google's sign-in service says to a token it doesn't take (any more)
    response = getattr(e, 'response', None)
    refused = response is not None and response.status_code in (401, 403) and response.url.endswith('/auth')
    return refused or isinstance(e, KeyError) and e.args == ('Auth',)

try:
    result = run()
except BaseException as e:
    result = {'signedOut': True} if signed_out(e) else {'error': 'Find Hub request failed or timed out. Try again later.'}
finally:
    signal.alarm(0)
    for driver in DRIVERS:
        try: driver.quit()
        except Exception: pass
OUTPUT.write(json.dumps(result) + '\n')
OUTPUT.flush()
os._exit(0)
