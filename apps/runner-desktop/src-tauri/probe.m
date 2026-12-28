#import <AppKit/AppKit.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <UserNotifications/UserNotifications.h>
#import <Security/Security.h>

#ifndef KOI_PREVIEW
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
#else
// Preview never requests authorization. Keep the delegate alive while the UI is hidden.
typedef void (*RunnerCallback)(void);
@interface RunnerNotifications : NSObject <UNUserNotificationCenterDelegate>
@property(nonatomic) RunnerCallback openWindow;
@property(nonatomic, copy) NSString *identifier;
@end
@implementation RunnerNotifications
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
    done(UNNotificationPresentationOptionBanner);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
 didReceiveNotificationResponse:(UNNotificationResponse *)response
          withCompletionHandler:(void (^)(void))done {
    if ([response.notification.request.identifier isEqualToString:self.identifier] &&
        [response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        dispatch_async(dispatch_get_main_queue(), ^{ self.openWindow(); });
    }
    done();
}
@end
static RunnerNotifications *runner;
void runner_install(RunnerCallback openWindow, RunnerCallback wake, RunnerCallback quit, uint64_t instance) {
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event){
        if ((event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask) == NSEventModifierFlagCommand &&
            [event.charactersIgnoringModifiers isEqualToString:@"q"]) {
            if (!event.isARepeat && !NSApp.modalWindow) quit();
            return nil;
        }
        return event;
    }];
    [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:NSWorkspaceDidWakeNotification
        object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *event){ wake(); }];
    if (!NSBundle.mainBundle.bundleIdentifier) return;
    runner = [RunnerNotifications new];
    runner.identifier = [NSString stringWithFormat:@"runner-%llu", instance];
    runner.openWindow = openWindow;
    UNUserNotificationCenter.currentNotificationCenter.delegate = runner;
}
void runner_alert(const char *text) {
    if (!runner) return;
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    if (!text) {
        [center removeDeliveredNotificationsWithIdentifiers:@[runner.identifier]];
        return;
    }
    NSString *body = [NSString stringWithUTF8String:text];
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings){
        if (settings.authorizationStatus != UNAuthorizationStatusAuthorized) return;
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = @"koi Runner";
        content.body = body;
        [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:runner.identifier
            content:content trigger:nil] withCompletionHandler:nil];
    }];
}
// Coordinates are in menu-bar points. Only the forked tail pivots at the peduncle.
static NSImage *koiImage(CGFloat angle) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(29,18) flipped:NO drawingHandler:^BOOL(NSRect rect) {
        CGContextRef c = NSGraphicsContext.currentContext.CGContext;
        CGContextSetGrayFillColor(c, 0, 1);
        CGContextSaveGState(c);
        CGContextTranslateCTM(c, 7, 8);
        CGContextRotateCTM(c, angle);
        CGContextMoveToPoint(c, 1, 0);
        CGContextAddCurveToPoint(c, -2, 1, -3, 5, -6, 5);
        CGContextAddCurveToPoint(c, -6, 3, -5, 1, -4, 0);
        CGContextAddCurveToPoint(c, -5, -1, -6, -3, -6, -5);
        CGContextAddCurveToPoint(c, -3, -5, -2, -1, 1, 0);
        CGContextFillPath(c);
        CGContextRestoreGState(c);
        CGContextMoveToPoint(c, 5.5, 8);
        CGContextAddCurveToPoint(c, 9, 9, 11, 12, 14, 13);
        CGContextAddQuadCurveToPoint(c, 15, 15, 17, 16);
        CGContextAddLineToPoint(c, 20, 14);
        CGContextAddCurveToPoint(c, 24, 14.5, 27, 12.5, 28, 10);
        CGContextAddQuadCurveToPoint(c, 26, 7.5, 23, 7);
        CGContextAddQuadCurveToPoint(c, 21, 8, 21, 11.5);
        CGContextAddQuadCurveToPoint(c, 19.5, 9, 21, 6.5);
        CGContextAddLineToPoint(c, 17, 3.5);
        CGContextAddLineToPoint(c, 16, 5.5);
        CGContextAddQuadCurveToPoint(c, 10, 5.5, 5.5, 8);
        CGContextClosePath(c);
        CGContextAddEllipseInRect(c, CGRectMake(23.5, 9.8, 1.9, 1.9));
        CGContextEOFillPath(c);

        // Cut staggered scales out of the template so they adapt to either menu bar tint.
        CGContextSetBlendMode(c, kCGBlendModeClear);
        CGContextSetLineWidth(c, 0.9);
        CGContextSetLineCap(c, kCGLineCapRound);
        const CGPoint scales[] = {{14.8,10.6}, {18.2,10.6}, {13.1,8}, {16.5,8}};
        for (size_t i = 0; i < sizeof(scales) / sizeof(scales[0]); i++) {
            CGPoint p = scales[i];
            CGContextMoveToPoint(c, p.x, p.y + 0.95);
            CGContextAddQuadCurveToPoint(c, p.x - 1.9, p.y, p.x, p.y - 0.95);
        }
        CGContextStrokePath(c);
        return YES;
    }];
    image.template = YES;
    return image;
}

static void showKoi(NSStatusBarButton *button, CGFloat angle) {
    button.image = koiImage(angle);
    if (getenv("KOI_PREVIEW_SMOKE")) {
        // Render the status item's vector template at 8x without capturing the user's menu bar.
        if (button.title.length) fprintf(stderr, "unexpected-tray-title\n");
        NSImage *image = button.image;
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
            pixelsWide:image.size.width * 8 pixelsHigh:image.size.height * 8 bitsPerSample:8
            samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace
            bytesPerRow:0 bitsPerPixel:0];
        rep.size = image.size;
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        [image drawAtPoint:NSZeroPoint fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1];
        [NSGraphicsContext restoreGraphicsState];
        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        fprintf(stderr, "tray-frame %s\n", [png base64EncodedStringWithOptions:0].UTF8String);
    }
}

void runner_koi(void *tray, bool animate) {
    NSStatusItem *item = (__bridge NSStatusItem *)tray;
    NSStatusBarButton *button = item.button;
    if (!animate) return showKoi(button, 0);
    static BOOL moving;
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        if (getenv("KOI_PREVIEW_SMOKE")) fprintf(stderr, "tray-reduced-motion\n");
        return;
    }
    if (moving) return;
    moving = YES;
    static const CGFloat angles[] = {-.32, -.48, -.16, .32, .46, .18, 0};
    for (int i = 0; i < sizeof(angles) / sizeof(angles[0]); i++) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, i * 45 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            showKoi(button, angles[i]);
            if (angles[i] == 0) moving = NO;
        });
    }
}

void runner_position(void *ptr, void *tray) {
    NSWindow *window = (__bridge NSWindow *)ptr;
    NSStatusItem *item = (__bridge NSStatusItem *)tray;
    NSWindow *anchor = item.button.window;
    NSScreen *screen = anchor.screen ?: window.screen ?: NSScreen.mainScreen;
    if (!screen || window.styleMask & NSWindowStyleMaskFullScreen) return;
    NSRect bounds = screen.visibleFrame;
    NSRect frame = window.frame;
    frame.size.width = MIN(frame.size.width, bounds.size.width);
    frame.size.height = MIN(frame.size.height, bounds.size.height);
    if (anchor) {
        frame.origin.x = NSMidX(anchor.frame) - NSWidth(frame)/2;
        frame.origin.y = NSMinY(anchor.frame) - NSHeight(frame);
    }
    frame.origin.x = MAX(NSMinX(bounds), MIN(frame.origin.x, NSMaxX(bounds)-NSWidth(frame)));
    frame.origin.y = MAX(NSMinY(bounds), MIN(frame.origin.y, NSMaxY(bounds)-NSHeight(frame)));
    [window setFrame:frame display:YES];
    [NSApp activate];
}
int runner_quit(int active, int appOnly) {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"退出 koi Runner？ / Quit koi Runner?";
    NSString *count = active < 0 ? @"未知 / Unknown" : @(active).stringValue;
    alert.informativeText = [NSString stringWithFormat:@"正在执行 / Active: %@\n仅退出界面不会停止后台接单。\nQuitting the UI leaves the service running and able to accept work.", count];
    [alert addButtonWithTitle:@"取消 / Cancel"];
    if (appOnly) {
        alert.informativeText = [NSString stringWithFormat:@"仅应用运行期间 · 正在执行 / App only · Active: %@\n等待工作结束并停止服务 / Drain work and stop the service.", count];
        if (active >= 0) [alert addButtonWithTitle:@"等待并完全退出 / Drain and Quit All"];
        return [alert runModal] == NSAlertSecondButtonReturn ? 2 : 0;
    }
    [alert addButtonWithTitle:@"仅退出界面 / Quit UI"];
    if (active >= 0) [alert addButtonWithTitle:active ? @"等待并完全退出 / Drain and Quit All" : @"完全退出 / Quit All"];
    return (int)([alert runModal] - NSAlertFirstButtonReturn);
}
#endif
