#pragma once
#include <Arduino.h>

struct ProbeStepResult {
  const char* name;
  bool writeOk;
  size_t writeBytes;
  bool readOk;
  size_t readBytes;
  uint8_t rx[128];
};