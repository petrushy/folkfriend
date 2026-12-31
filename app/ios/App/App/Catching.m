#import "Detector.h"

NSString *FFCatching(void (NS_NOESCAPE ^body)(void)) {
    @try {
        body();
        return nil;
    } @catch (NSException *exception) {
        return exception.reason ?: exception.name;
    }
}
