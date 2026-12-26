#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>

// The service owns this process. No caller-supplied result or prompt is accepted.
int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSString *action = @(argv[1]);
        if (![action isEqualToString:@"recover"] && ![action hasPrefix:@"approve:"] && ![action hasPrefix:@"discard:"] && ![action isEqualToString:@"limit"]) return 2;
        LAContext *context = [LAContext new];
        if (![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:NULL]) return 2;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block BOOL accepted = NO;
        NSString *reason = [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"]
            ? @"解除 koi Runner 开发预览的紧急停止。不会授予新的执行权限。"
            : @"Release emergency stop for koi Runner Development. No new permissions will be granted.";
        if ([action hasPrefix:@"approve:"])
            reason = [NSString stringWithFormat:@"koi Runner · 批准本机权限 / Approve local permissions\n%@", [action substringFromIndex:8]];
        if ([action hasPrefix:@"discard:"])
            reason = [NSString stringWithFormat:@"koi Runner · 永久丢弃未交付的本机回复 / Permanently discard undelivered local reply\n%@", [action substringFromIndex:8]];
        if ([action isEqualToString:@"limit"]) reason = @"koi Runner · 修改后台额度 / Change background limit";
        [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason
            reply:^(BOOL success, NSError *error) {
                accepted = success && error == nil;
                dispatch_semaphore_signal(done);
            }];
        long expired = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 25 * NSEC_PER_SEC));
        [context invalidate];
        return !expired && accepted ? 0 : 1;
    }
}
