#import <AppKit/AppKit.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <UserNotifications/UserNotifications.h>
#import <Security/Security.h>

// Probe only a new temporary keychain, never the user's login items.
void native_probe(void) {
    LAContext *context = [LAContext new];
    fprintf(stderr,"accessory=%d ownerAuthAvailable=%d\n", NSApp.activationPolicy == NSApplicationActivationPolicyAccessory,
        [context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:nil]);
    [[UNUserNotificationCenter currentNotificationCenter] getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s){
        fprintf(stderr,"notificationStatus=%ld\n", (long)s.authorizationStatus);
    }];
    NSString *path = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    SecKeychainRef chain = NULL;
    NSString *pass = NSUUID.UUID.UUIDString;
    OSStatus rc = SecKeychainCreate(path.fileSystemRepresentation,(UInt32)pass.length,pass.UTF8String,false,NULL,&chain);
    if (!rc) {
        rc = SecKeychainAddGenericPassword(chain,2,"D0",4,"test",6,"sample",NULL);
        UInt32 size = 0; void *data = NULL;
        if (!rc) rc = SecKeychainFindGenericPassword(chain,2,"D0",4,"test",&size,&data,NULL);
        fprintf(stderr,"temporaryKeychainRoundtrip=%d\n", !rc && size==6 && !memcmp(data,"sample",6));
        if(data) SecKeychainItemFreeContent(NULL,data);
        fprintf(stderr,"temporaryKeychainDelete=%d\n", (int)SecKeychainDelete(chain));
        CFRelease(chain);
    } else fprintf(stderr,"temporaryKeychainCreateError=%d\n", (int)rc);
}
void picker(void) {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.allowsMultipleSelection = NO;
    [panel beginWithCompletionHandler:^(NSModalResponse result){
        fprintf(stderr,"pickerAccepted=%d\n",result == NSModalResponseOK);
    }];
}

// Exercise only our own AppKit views. No accessibility grants or global input events.
void test_tray(void *item) {
    NSStatusItem *status = (__bridge NSStatusItem *)item;
    NSView *target = nil;
    for (NSView *view in status.button.subviews) {
        if ([NSStringFromClass(view.class) isEqualToString:@"TaoTrayTarget"]) target = view;
    }
    if (!target) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSEvent *(^event)(NSEventType) = ^NSEvent *(NSEventType type){
            return [NSEvent mouseEventWithType:type location:NSMakePoint(5,5) modifierFlags:0
                timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:target.window.windowNumber
                context:nil eventNumber:1 clickCount:1 pressure:1];
        };
        [target mouseDown:event(NSEventTypeLeftMouseDown)];
        [target mouseUp:event(NSEventTypeLeftMouseUp)];
        id listener = [NSNotificationCenter.defaultCenter addObserverForName:NSMenuDidBeginTrackingNotification
            object:status.menu queue:nil usingBlock:^(NSNotification *event){
                fprintf(stderr,"rightMenu=%ld\n",(long)status.menu.numberOfItems);

            }];
        NSTimer *dismiss = [NSTimer timerWithTimeInterval:0.12 repeats:YES block:^(NSTimer *t){ [status.menu cancelTracking]; }];
        [NSRunLoop.mainRunLoop addTimer:dismiss forMode:NSEventTrackingRunLoopMode];
        [target rightMouseDown:event(NSEventTypeRightMouseDown)];
        [dismiss invalidate];
        [NSNotificationCenter.defaultCenter removeObserver:listener];
    });
}

// Only explicit menu actions may open authorization prompts.
typedef void (*OpenDetail)(void);
@interface D0Notifications : NSObject <UNUserNotificationCenterDelegate>
@property(nonatomic) OpenDetail openDetail;
@end
@implementation D0Notifications
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
    done(UNNotificationPresentationOptionBanner);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
 didReceiveNotificationResponse:(UNNotificationResponse *)response
          withCompletionHandler:(void (^)(void))done {
    if ([response.notification.request.identifier isEqualToString:@"D0"] &&
        [response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        dispatch_async(dispatch_get_main_queue(), ^{ self.openDetail(); });
    }
    done();
}
@end
void notification_test(OpenDetail callback) {
    static D0Notifications *delegate;
    delegate = [D0Notifications new];
    delegate.openDetail = callback;
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    center.delegate = delegate;
    [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert completionHandler:^(BOOL granted, NSError *error) {
        if (!granted) { fprintf(stderr,"notificationDeclined\n"); return; }
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = @"Runner D0";
        content.body = @"Open synthetic task details";
        [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:@"D0" content:content trigger:nil]
            withCompletionHandler:^(NSError *err){ fprintf(stderr,"notificationSent=%d\n",err==nil); }];
    }];
}
void auth_test(void) {
    LAContext *context = [LAContext new];
    [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:@"Runner D0: test only, no permissions granted"
        reply:^(BOOL ok,NSError *error){fprintf(stderr,"ownerAuthResult=%d\n",ok);}];
}
