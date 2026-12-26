#import <Foundation/Foundation.h>
#import <Security/Security.h>

// Only opaque account identifiers cross argv. Item data uses private pipes.
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 3) return 2;
    NSString *op = @(argv[1]);
    NSString *account = @(argv[2]);
    if (account.length != 64 || [account rangeOfCharacterFromSet:
        [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location != NSNotFound) return 2;
    NSMutableDictionary *query = [@{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: @"io.koi.runner.desktop.device",
      (__bridge id)kSecAttrAccount: account,
      (__bridge id)kSecAttrSynchronizable: @NO
    } mutableCopy];
    if ([op isEqualToString:@"add"]) {
      NSData *value = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
      if (!value.length || value.length > 4096) return 2;
      query[(__bridge id)kSecValueData] = value;
      query[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;
      return SecItemAdd((__bridge CFDictionaryRef)query, NULL) == errSecSuccess ? 0 : 1;
    }
    if ([op isEqualToString:@"delete"]) {
      OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
      return status == errSecSuccess || status == errSecItemNotFound ? 0 : 1;
    }
    if (![op isEqualToString:@"get"]) return 2;
    query[(__bridge id)kSecReturnData] = @YES;
    CFTypeRef data = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &data);
    if (status == errSecItemNotFound) return 3;
    if (status != errSecSuccess) return 1;
    [[NSFileHandle fileHandleWithStandardOutput] writeData:CFBridgingRelease(data)];
    return 0;
  }
}
