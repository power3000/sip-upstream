/**
 * [INPUT]: macOS WebKit (WKWebsiteDataStore / WKHTTPCookieStore / WKWebsiteDataRecord) and Foundation (NSHTTPCookie / NSJSONSerialization)
 * [OUTPUT]: C ABI helpers sip_read_wk_cookies_json, sip_clear_wk_cookies, sip_wk_fetch_page_json, and sip_free_cstr for ext/sip-native
 * [POS]: Native macOS Objective-C bridge reading HttpOnly cookies and clearing cookies/localStorage/sessionStorage from Sip's embedded WKWebView login dialogs
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
#include <stdlib.h>
#include <string.h>

static BOOL sip_domain_matches_list(NSString *domain, NSArray<NSString *> *targets) {
    if (!domain || domain.length == 0) return NO;
    NSString *d = [[domain lowercaseString] stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@"."]];
    for (NSString *raw in targets) {
        NSString *t = [[raw lowercaseString] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (t.length == 0) continue;
        if ([d isEqualToString:t] || [d hasSuffix:[@"." stringByAppendingString:t]]) {
            return YES;
        }
    }
    return NO;
}

char *sip_read_wk_cookies_json(void) {
    // Must not block main thread waiting on a main-queue async callback
    if ([NSThread isMainThread]) {
        return strdup("[]");
    }

    __block char *result = NULL;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            WKWebsiteDataStore *store = [WKWebsiteDataStore defaultDataStore];
            WKHTTPCookieStore *cookieStore = store.httpCookieStore;
            [cookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
                @autoreleasepool {
                    NSMutableArray *arr = [NSMutableArray arrayWithCapacity:cookies.count];
                    for (NSHTTPCookie *c in cookies) {
                        if (!c.name || !c.value || !c.domain) continue;
                        [arr addObject:@{
                            @"name": c.name,
                            @"value": c.value,
                            @"domain": c.domain,
                            @"httpOnly": @(c.isHTTPOnly),
                            @"secure": @(c.isSecure),
                        }];
                    }
                    NSError *err = nil;
                    NSData *data = [NSJSONSerialization dataWithJSONObject:arr options:0 error:&err];
                    if (data && !err) {
                        NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
                        if (str) {
                            result = strdup([str UTF8String]);
                        }
                    }
                    dispatch_semaphore_signal(sem);
                }
            }];
        }
    });

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
    dispatch_semaphore_wait(sem, timeout);
    return result ? result : strdup("[]");
}

int sip_clear_wk_cookies(const char *domains_csv) {
    if (!domains_csv || domains_csv[0] == '\0' || [NSThread isMainThread]) {
        return 0;
    }

    NSString *csv = [NSString stringWithUTF8String:domains_csv];
    NSArray<NSString *> *targets = [csv componentsSeparatedByString:@","];
    __block int cookieDeleted = 0;
    __block int storageDeleted = 0;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            WKWebsiteDataStore *store = [WKWebsiteDataStore defaultDataStore];
            WKHTTPCookieStore *cookieStore = store.httpCookieStore;
            dispatch_group_t grp = dispatch_group_create();

            // 1. Clear matching HTTP cookies
            dispatch_group_enter(grp);
            [cookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
                @autoreleasepool {
                    NSMutableArray<NSHTTPCookie *> *toDelete = [NSMutableArray array];
                    for (NSHTTPCookie *c in cookies) {
                        if (sip_domain_matches_list(c.domain, targets)) {
                            [toDelete addObject:c];
                        }
                    }
                    for (NSHTTPCookie *c in toDelete) {
                        dispatch_group_enter(grp);
                        [cookieStore deleteCookie:c completionHandler:^{
                            cookieDeleted += 1;
                            dispatch_group_leave(grp);
                        }];
                    }
                    dispatch_group_leave(grp);
                }
            }];

            // 2. Clear matching localStorage & sessionStorage (e.g. Jike JK_ACCESS_TOKEN)
            NSSet<NSString *> *storageTypes = [NSSet setWithObjects:
                WKWebsiteDataTypeLocalStorage,
                WKWebsiteDataTypeSessionStorage,
                nil];
            dispatch_group_enter(grp);
            [store fetchDataRecordsOfTypes:storageTypes completionHandler:^(NSArray<WKWebsiteDataRecord *> *records) {
                @autoreleasepool {
                    NSMutableArray<WKWebsiteDataRecord *> *matchingRecords = [NSMutableArray array];
                    for (WKWebsiteDataRecord *record in records) {
                        if (sip_domain_matches_list(record.displayName, targets)) {
                            [matchingRecords addObject:record];
                        }
                    }
                    if (matchingRecords.count == 0) {
                        dispatch_group_leave(grp);
                        return;
                    }
                    int count = (int)matchingRecords.count;
                    [store removeDataOfTypes:storageTypes forDataRecords:matchingRecords completionHandler:^{
                        storageDeleted += count;
                        dispatch_group_leave(grp);
                    }];
                }
            }];

            dispatch_group_notify(grp, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                dispatch_semaphore_signal(sem);
            });
        }
    });

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
    dispatch_semaphore_wait(sem, timeout);
    return cookieDeleted + storageDeleted;
}

void sip_free_cstr(char *ptr) {
    if (ptr) {
        free(ptr);
    }
}

@interface SipWkPageFetcher : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, copy) NSString *jsExpr;
@property (nonatomic, strong) dispatch_semaphore_t sem;
@property (nonatomic, assign) BOOL finished;
@property (nonatomic, assign) NSInteger pollCount;
@property (nonatomic, assign) char *resultCStr;
@property (nonatomic, copy) void (^onCleanup)(void);
@end

@implementation SipWkPageFetcher

- (void)finishWithJSON:(NSString *)jsonStr {
    if (self.finished) return;
    self.finished = YES;
    if (jsonStr && jsonStr.length > 0 && !self.resultCStr) {
        self.resultCStr = strdup([jsonStr UTF8String]);
    }
    self.webView.navigationDelegate = nil;
    [self.webView stopLoading];
    self.webView = nil;
    dispatch_semaphore_signal(self.sem);
    if (self.onCleanup) {
        self.onCleanup();
        self.onCleanup = nil;
    }
}

- (void)schedulePollAfterDelay:(NSTimeInterval)delay {
    if (self.finished) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (self.finished || !self.webView) return;
        [self.webView evaluateJavaScript:self.jsExpr completionHandler:^(id val, NSError *err) {
            if (self.finished) return;
            NSString *str = [val isKindOfClass:[NSString class]] ? (NSString *)val : nil;
            BOOL done = NO;
            if (str.length > 0) {
                NSData *data = [str dataUsingEncoding:NSUTF8StringEncoding];
                if (data) {
                    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    if ([parsed isKindOfClass:[NSDictionary class]]) {
                        NSDictionary *dict = (NSDictionary *)parsed;
                        if ([dict[@"ready"] boolValue] || [dict[@"blocked"] boolValue]) {
                            done = YES;
                        }
                    }
                }
            }
            if (done) {
                [self finishWithJSON:str];
                return;
            }
            self.pollCount += 1;
            if (self.pollCount >= 14) {
                [self finishWithJSON:str ?: @""];
                return;
            }
            [self schedulePollAfterDelay:0.35];
        }];
    });
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (self.finished) return;
    [self schedulePollAfterDelay:0.4];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error && error.code == NSURLErrorCancelled) return;
    [self finishWithJSON:@""];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error && error.code == NSURLErrorCancelled) return;
    [self finishWithJSON:@""];
}

@end

char *sip_wk_fetch_page_with_script(
    const char *url_cstr,
    const char *bootstrap_js_cstr,
    const char *js_expr_cstr,
    int timeout_ms
) {
    if (!url_cstr || !js_expr_cstr || url_cstr[0] == '\0' || js_expr_cstr[0] == '\0' || [NSThread isMainThread]) {
        return strdup("");
    }
    NSString *urlStr = [NSString stringWithUTF8String:url_cstr];
    NSString *bootStr = (bootstrap_js_cstr && bootstrap_js_cstr[0] != '\0')
        ? [NSString stringWithUTF8String:bootstrap_js_cstr]
        : nil;
    NSString *jsStr = [NSString stringWithUTF8String:js_expr_cstr];
    NSURL *targetUrl = [NSURL URLWithString:urlStr];
    if (!targetUrl || !jsStr) {
        return strdup("");
    }

    int clamped = timeout_ms < 3000 ? 3000 : (timeout_ms > 20000 ? 20000 : timeout_ms);
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block SipWkPageFetcher *strongFetcher = nil;

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
            cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
            if (bootStr && bootStr.length > 0) {
                WKUserScript *script = [[WKUserScript alloc]
                    initWithSource:bootStr
                     injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                  forMainFrameOnly:YES];
                [cfg.userContentController addUserScript:script];
            }
            WKWebView *wv = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1280, 900) configuration:cfg];
            wv.customUserAgent = @"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

            SipWkPageFetcher *fetcher = [[SipWkPageFetcher alloc] init];
            fetcher.webView = wv;
            fetcher.jsExpr = jsStr;
            fetcher.sem = sem;
            __block SipWkPageFetcher *holderRef = fetcher;
            fetcher.onCleanup = ^{
                holderRef = nil;
            };
            strongFetcher = fetcher;
            wv.navigationDelegate = fetcher;

            NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:targetUrl];
            NSString *hostLower = targetUrl.host.lowercaseString ?: @"";
            if ([hostLower containsString:@"zhihu.com"]) {
                [req setValue:@"https://www.zhihu.com/" forHTTPHeaderField:@"Referer"];
            } else if ([hostLower containsString:@"xiaohongshu.com"]) {
                [req setValue:@"https://www.xiaohongshu.com/" forHTTPHeaderField:@"Referer"];
            } else if (hostLower.length > 0) {
                [req setValue:[NSString stringWithFormat:@"https://%@/", hostLower] forHTTPHeaderField:@"Referer"];
            }
            [wv loadRequest:req];
        }
    });

    dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)clamped * NSEC_PER_MSEC);
    long timedOut = dispatch_semaphore_wait(sem, deadline);

    __block char *outCStr = NULL;
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (strongFetcher) {
            if (timedOut != 0 && !strongFetcher.finished) {
                [strongFetcher finishWithJSON:@""];
            }
            outCStr = strongFetcher.resultCStr;
            strongFetcher.resultCStr = NULL;
            strongFetcher = nil;
        }
    });
    return outCStr ? outCStr : strdup("");
}

char *sip_wk_fetch_page_json(const char *url_cstr, const char *js_expr_cstr, int timeout_ms) {
    return sip_wk_fetch_page_with_script(url_cstr, NULL, js_expr_cstr, timeout_ms);
}
