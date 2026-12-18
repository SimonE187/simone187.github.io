---
title: Mixed-signal oscilloscope
kind: PCB · Test equipment
description: An STM32-based oscilloscope with two analogue and eight logic channels, streaming to a PC over USB.
status: schematic-in-review
order: 1
page: true
design: /design/oscilloscope/
design_views: schematic   # no board yet; remove when the board files are added
design_intro: Revision B of the schematic, in review. Open a sheet, hover a part for its value or search for one, and pick a block below.
photos:
  - file: schematic-light.webp
    file_dark: schematic-dark.webp
    home_only: true
    alt: Top-level schematic, with the microcontroller in the middle connected to power, digital and analogue front ends, USB, references and an expansion port
---

## Overview

The board samples with the internal ADCs of an STM32H743 and streams to a PC over high-speed USB, where the processing and display happen. An expansion header with I2C, SPI and spare GPIO leaves room for add-ons later.

### Two analogue channels

- DC/AC coupling and ×1/÷10 attenuation, switched by latching relays
- Gain of ×2, ×4, ×8 or ×20, selected in firmware
- Both inputs survive ±30 V
- 12-bit and 8-bit modes, with a dual-interleaved mode possible on channel B
- Anti-alias filtering selected to suit the mode, for a bandwidth of up to 4 MHz with channel B interleaved
- An external comparator on each channel for the hardware trigger
- An output from the STM32's DAC, for calibration or as a low-frequency signal source

### Eight digital channels

- One comparator per channel, with its threshold set by external DACs and about 100 mV of hysteresis
- The STM32's DCMI as an 8-channel sampler, aiming for 60 MSPS, clocked by a timer or by channel 7's signal for state capture
- Channel 7 can also be the external trigger for analogue capture

### Power

- Powered over USB, with an alternative input on a power header
- Protection against back-feeding the supply rails through the inputs, if a live circuit is probed while the scope is off
- Inrush limiting and overvoltage cut-off
