#include <stddef.h>
#include <stdint.h>

typedef struct FFDetector FFDetector;
// One owner per handle. Calls must be serialized. A null result signals failure.
FFDetector *ff_detector_create(const uint8_t *json, size_t length);
char *ff_detector_query(FFDetector *detector, const float *pcm, size_t count, uint32_t rate);
void ff_detector_free_result(char *result);
void ff_detector_destroy(FFDetector *detector);
